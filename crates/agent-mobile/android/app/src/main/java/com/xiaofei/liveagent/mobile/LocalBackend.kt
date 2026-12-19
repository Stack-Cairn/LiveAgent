package com.xiaofei.liveagent.mobile

import java.io.BufferedReader
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

sealed interface BackendState {
    data object Starting : BackendState

    /** [origin] serves the WebUI; [token] signs it in. */
    data class Ready(val origin: String, val token: String) : BackendState

    data class Failed(val detail: String) : BackendState

    data object Stopped : BackendState
}

/**
 * Runs K-brain and the Gateway as child processes on this device, and restarts
 * them when Android or a crash takes one down. The Gateway talks to K-brain
 * directly (its `-kbrain-url` mode), so no desktop app is involved.
 *
 * Both programs exit when their stdin closes, so they never outlive the app.
 * Plain JVM code: the tests drive it with shell scripts.
 */
class LocalBackend(
    private val config: Config,
    private val ports: PortStore,
    private val onState: (BackendState) -> Unit,
) {
    class Config(
        val kbrainCommand: List<String>,
        val gatewayCommand: List<String>,
        val dataDir: File,
        val workspaceDir: File,
        val cacheDir: File,
        val timeZone: String,
        val startTimeoutMillis: Long = 90_000,
        val restartDelayMillis: Long = 1_000,
    )

    /** The WebUI keeps settings per origin, so its port has to survive restarts. */
    interface PortStore {
        var port: Int
    }

    private val token = randomHex()
    private val lock = Object()
    private var stopped = false
    private val children = mutableListOf<Process>()
    private var worker: Thread? = null

    /** Reports [BackendState.Ready] or [BackendState.Failed]. Waits for [previous] first: two backends must not share the data directory. */
    fun start(previous: Thread? = null) {
        worker = thread(name = "local-backend") {
            previous?.join()
            supervise()
        }
    }

    /** Returns once both programs are gone. */
    fun stop() {
        synchronized(lock) {
            stopped = true
            lock.notifyAll()
        }
        stopChildren()
        worker?.join(STOP_TIMEOUT_MILLIS * 2)
    }

    private fun supervise() {
        var failures = 0
        while (true) {
            val startedAt = System.nanoTime()
            val reason = try {
                runOnce()
            } catch (error: IOException) {
                error.message ?: error.javaClass.simpleName
            } finally {
                stopChildren()
            }
            val ranFor = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
            failures = if (ranFor > STABLE_MILLIS) 1 else failures + 1
            if (failures > MAX_RESTARTS) publish(BackendState.Failed(reason))
            if (failures > MAX_RESTARTS || !sleepUnlessStopped(config.restartDelayMillis * failures)) break
        }
    }

    /** Starts both programs and blocks until either exits; returns why. */
    private fun runOnce(): String {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(config.startTimeoutMillis)
        config.workspaceDir.mkdirs()
        config.dataDir.mkdirs()

        val port = reservePort()
        val kbrainToken = randomHex()
        val kbrainData = File(config.dataDir, "k-brain")
        val kbrain = spawn(
            config.kbrainCommand + listOf("-listen", "127.0.0.1:0", "-data-dir", kbrainData.path, "-parent-stdio"),
            mapOf("K_BRAIN_BACKEND_TOKEN" to kbrainToken, "LIVEAGENT_HOME" to kbrainData.path),
        )
        val kbrainUrl = kbrain.awaitReadyUrl(deadline) ?: return kbrain.failure("K-brain")

        val nonce = randomHex()
        val gateway = spawn(
            config.gatewayCommand,
            mapOf(
                "LIVEAGENT_GATEWAY_HTTP_ADDR" to "127.0.0.1:$port",
                "LIVEAGENT_GATEWAY_DATA_DIR" to File(config.dataDir, "gateway").path,
                "LIVEAGENT_GATEWAY_TOKEN" to token,
                "LIVEAGENT_GATEWAY_INSTANCE_NONCE" to nonce,
                "LIVEAGENT_GATEWAY_DESKTOP_PARENT" to "1",
                "LIVEAGENT_GATEWAY_KBRAIN_URL" to kbrainUrl,
                "LIVEAGENT_GATEWAY_KBRAIN_TOKEN" to kbrainToken,
                // Without it the Gateway takes a restarted K-brain for another one and refuses it.
                "LIVEAGENT_GATEWAY_KBRAIN_EPHEMERAL_PORT" to "true",
                "LIVEAGENT_GATEWAY_IMAGE_KBRAIN_URL" to kbrainUrl,
                "LIVEAGENT_GATEWAY_IMAGE_KBRAIN_TOKEN" to kbrainToken,
            ),
        )
        val origin = "http://127.0.0.1:$port"
        while (!answersAs(origin, nonce)) {
            if (!gateway.process.isAlive || System.nanoTime() > deadline) return gateway.failure("Gateway")
            if (!sleepUnlessStopped(PROBE_MILLIS)) return "stopped"
        }
        publish(BackendState.Ready(origin, token))

        while (true) {
            if (gateway.process.waitFor(WATCH_MILLIS, TimeUnit.MILLISECONDS)) return gateway.failure("Gateway")
            if (!kbrain.process.isAlive) return kbrain.failure("K-brain")
        }
    }

    private fun spawn(command: List<String>, environment: Map<String, String>): Child {
        val builder = ProcessBuilder(command).directory(config.workspaceDir).redirectErrorStream(true)
        builder.environment().apply {
            put("HOME", config.dataDir.path)
            put("TMPDIR", config.cacheDir.path)
            put("TZ", config.timeZone)
            putAll(environment)
        }
        synchronized(lock) {
            if (stopped) throw IOException("stopped")
            return Child(builder.start().also(children::add))
        }
    }

    private fun stopChildren() {
        val running = synchronized(lock) { children.toList().also { children.clear() } }
        // EOF on stdin asks for a clean shutdown; force only what ignores it.
        running.asReversed().forEach { child ->
            try {
                child.outputStream.close()
            } catch (_: IOException) {
                // Already gone.
            }
        }
        running.forEach { if (!it.waitFor(STOP_TIMEOUT_MILLIS, TimeUnit.MILLISECONDS)) it.destroyForcibly() }
    }

    /**
     * Prefers the remembered port, because a new one resets the WebUI's own
     * settings. Programs of a killed app may need a moment to let go of it.
     */
    private fun reservePort(): Int {
        val remembered = ports.port
        if (remembered in PORT_RANGE) {
            repeat(PORT_ATTEMPTS) {
                if (isFree(remembered)) return remembered
                if (!sleepUnlessStopped(WATCH_MILLIS)) return remembered
            }
        }
        return generateSequence { PORT_RANGE.random() }.first(::isFree).also { ports.port = it }
    }

    private fun isFree(port: Int): Boolean = try {
        ServerSocket(port, 1, InetAddress.getByName("127.0.0.1")).close()
        true
    } catch (_: IOException) {
        false
    }

    /** Another app may hold the port: only our own Gateway knows the nonce. */
    private fun answersAs(origin: String, nonce: String): Boolean {
        val connection = URL("$origin/healthz").openConnection() as HttpURLConnection
        return try {
            connection.connectTimeout = PROBE_TIMEOUT_MILLIS
            connection.readTimeout = PROBE_TIMEOUT_MILLIS
            connection.setRequestProperty("X-LiveAgent-Instance-Probe", sha256Hex(nonce))
            connection.responseCode == 200 && connection.getHeaderField("X-LiveAgent-Instance") == nonce
        } catch (_: IOException) {
            false
        } finally {
            connection.disconnect()
        }
    }

    private fun publish(state: BackendState) {
        if (!isStopped()) onState(state)
    }

    private fun isStopped() = synchronized(lock) { stopped }

    /** False when [stop] was called in the meantime. */
    private fun sleepUnlessStopped(millis: Long): Boolean = synchronized(lock) {
        if (!stopped) lock.wait(millis)
        !stopped
    }

    /** A running program with its recent output; reading it also keeps the pipe from filling up. */
    private class Child(val process: Process) {
        private val monitor = Object()
        private val tail = ArrayDeque<String>()
        private var closed = false
        private var readyUrl: String? = null

        init {
            thread(name = "backend-output", isDaemon = true) {
                try {
                    process.inputStream.bufferedReader().use(::drain)
                } catch (_: IOException) {
                    // The process was killed.
                }
                synchronized(monitor) {
                    closed = true
                    monitor.notifyAll()
                }
            }
        }

        private fun drain(reader: BufferedReader) {
            reader.forEachLine { line ->
                synchronized(monitor) {
                    tail.addLast(line.take(MAX_LINE))
                    if (tail.size > TAIL_LINES) tail.removeFirst()
                    if (line.startsWith(READY_PREFIX)) readyUrl = line.removePrefix(READY_PREFIX).trim()
                    monitor.notifyAll()
                }
            }
        }

        /** The address K-brain prints once it listens; null when it exits or takes too long. */
        fun awaitReadyUrl(deadline: Long): String? = synchronized(monitor) {
            while (readyUrl == null && !closed) {
                val left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
                if (left <= 0) break
                monitor.wait(left)
            }
            readyUrl
        }

        fun failure(name: String): String {
            val exited = process.waitFor(WATCH_MILLIS, TimeUnit.MILLISECONDS)
            val status = if (exited) "exited with code ${process.exitValue()}" else "did not start in time"
            return synchronized(monitor) { (listOf("$name $status") + tail).joinToString("\n") }
        }
    }

    private companion object {
        const val READY_PREFIX = "k-brain backend listening on "
        const val MAX_RESTARTS = 3
        const val STABLE_MILLIS = 60_000L
        const val STOP_TIMEOUT_MILLIS = 3_000L
        const val WATCH_MILLIS = 500L
        const val PROBE_MILLIS = 100L
        const val PROBE_TIMEOUT_MILLIS = 2_000
        const val PORT_ATTEMPTS = 10
        const val TAIL_LINES = 12
        const val MAX_LINE = 500

        /** Below Linux's ephemeral range, so outgoing connections cannot take the port. */
        val PORT_RANGE = 20_000..32_000

        fun randomHex(): String = hex(ByteArray(32).also(SecureRandom()::nextBytes))

        fun sha256Hex(text: String): String = hex(MessageDigest.getInstance("SHA-256").digest(text.toByteArray()))

        fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }
    }
}
