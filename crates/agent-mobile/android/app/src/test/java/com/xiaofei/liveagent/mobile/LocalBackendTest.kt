package com.xiaofei.liveagent.mobile

import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Runs real child processes ([FakeProgram]) through start, crash and stop. */
class LocalBackendTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val states = LinkedBlockingQueue<BackendState>()
    private val ports = object : LocalBackend.PortStore {
        override var port = 0
    }
    private val started = mutableListOf<LocalBackend>()
    private val log by lazy { folder.newFile("log") }

    @After
    fun stopAll() = started.forEach(LocalBackend::stop)

    private fun backend(
        kbrain: List<String> = FakeProgram.command("kbrain", log),
        gateway: List<String> = FakeProgram.command("gateway", log),
    ) = LocalBackend(
        LocalBackend.Config(
            kbrainCommand = kbrain,
            gatewayCommand = gateway,
            dataDir = File(folder.root, "data"),
            workspaceDir = File(folder.root, "workspace"),
            cacheDir = folder.root,
            timeZone = "Asia/Shanghai",
            startTimeoutMillis = 20_000,
            restartDelayMillis = 10,
        ),
        ports,
        states::add,
    ).also(started::add)

    private fun nextState(): BackendState = states.poll(30, TimeUnit.SECONDS) ?: error("no state: ${log.readText()}")

    @Test
    fun startsBothProgramsAndStopsThemCleanly() {
        val backend = backend()
        backend.start()
        val ready = nextState() as BackendState.Ready
        assertEquals("http://127.0.0.1:${ports.port}", ready.origin)
        assertEquals(64, ready.token.length)

        backend.stop()
        assertEquals(setOf("kbrain start", "gateway start", "kbrain eof", "gateway eof"), log.readLines().toSet())
        assertNull(states.poll())
    }

    @Test
    fun restartsACrashedProgramBehindTheSameAddress() {
        backend().start()
        val ready = nextState()
        val kbrain = ProcessHandle.current().children().toList().minBy { it.info().startInstant().get() }
        kbrain.destroyForcibly()
        assertEquals(ready, nextState())
        assertEquals(2, log.readLines().count { it == "gateway start" })
    }

    @Test
    fun reportsWhyItCannotStart() {
        backend(kbrain = FakeProgram.command("kbrain", log, "crash")).start()
        val failed = nextState() as BackendState.Failed
        assertTrue(failed.detail, "code 3" in failed.detail && "cannot open database" in failed.detail)
        assertEquals(4, log.readLines().size)
    }

    @Test
    fun missingProgramIsReported() {
        backend(gateway = listOf("/nonexistent/gateway")).start()
        assertTrue((nextState() as BackendState.Failed).detail.contains("/nonexistent/gateway"))
    }

    @Test
    fun aRestartKeepsThePortAndWaitsForTheOldPrograms() {
        val first = backend()
        first.start()
        val before = nextState() as BackendState.Ready
        val stopping = kotlin.concurrent.thread { first.stop() }
        backend().start(previous = stopping)
        val after = nextState() as BackendState.Ready
        assertEquals(before.origin, after.origin)
        assertNotEquals(before.token, after.token)
        assertTrue(log.readLines().indexOf("kbrain eof") < log.readLines().lastIndexOf("kbrain start"))
    }

    @Test
    fun movesToAnotherPortWhenItsOwnIsTaken() {
        ports.port = 20_123
        ServerSocket(ports.port, 1, InetAddress.getByName("127.0.0.1")).use { holder ->
            backend().start()
            val ready = nextState() as BackendState.Ready
            assertNotEquals("http://127.0.0.1:${holder.localPort}", ready.origin)
            assertEquals("http://127.0.0.1:${ports.port}", ready.origin)
        }
    }
}
