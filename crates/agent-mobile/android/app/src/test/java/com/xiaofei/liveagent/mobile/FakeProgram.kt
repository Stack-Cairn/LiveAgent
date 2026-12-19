package com.xiaofei.liveagent.mobile

import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.security.MessageDigest
import kotlin.concurrent.thread
import kotlin.system.exitProcess

/**
 * Stands in for K-brain and the Gateway in [LocalBackendTest]: the same
 * environment, startup line, health check and stdin contract as the real ones.
 */
object FakeProgram {
    fun command(role: String, log: File, vararg options: String): List<String> = listOf(
        File(System.getProperty("java.home"), "bin/java").path,
        "-cp",
        System.getProperty("java.class.path"),
        FakeProgram::class.java.name,
        role,
        log.path,
    ) + options

    @JvmStatic
    fun main(args: Array<String>) {
        val (role, log) = args
        File(log).appendText("$role start\n")
        if ("crash" in args) {
            println("cannot open database")
            exitProcess(3)
        }
        if (role == "kbrain") serveKbrain(args) else serveGateway()
        while (System.`in`.read() != -1) Unit
        File(log).appendText("$role eof\n")
        exitProcess(0)
    }

    private fun serveKbrain(args: Array<String>) {
        check("-parent-stdio" in args && "-data-dir" in args)
        check(System.getenv("K_BRAIN_BACKEND_TOKEN").length == 64)
        println("k-brain backend listening on http://127.0.0.1:1")
    }

    private fun serveGateway() {
        check(System.getenv("LIVEAGENT_GATEWAY_KBRAIN_URL") == "http://127.0.0.1:1")
        val port = System.getenv("LIVEAGENT_GATEWAY_HTTP_ADDR").substringAfter(':').toInt()
        val nonce = System.getenv("LIVEAGENT_GATEWAY_INSTANCE_NONCE")
        val probe = MessageDigest.getInstance("SHA-256").digest(nonce.toByteArray()).joinToString("") { "%02x".format(it) }
        val server = ServerSocket(port, 8, InetAddress.getByName("127.0.0.1"))
        thread(isDaemon = true) {
            while (true) {
                server.accept().use { socket ->
                    val request = socket.getInputStream().bufferedReader().lineSequence().takeWhile { it.isNotEmpty() }.toList()
                    val header = if (request.any { it.endsWith(probe) }) "X-LiveAgent-Instance: $nonce\r\n" else ""
                    socket.getOutputStream().write("HTTP/1.1 200 OK\r\n${header}Content-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                }
            }
        }
    }
}
