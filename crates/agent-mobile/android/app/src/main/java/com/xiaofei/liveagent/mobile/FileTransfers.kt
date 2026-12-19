package com.xiaofei.liveagent.mobile

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors

/** `<input type="file">` and page downloads, both through the system document UI. */
class FileTransfers(private val activity: ComponentActivity, savedState: Bundle?) {
    private var uploadCallback: ValueCallback<Array<Uri>>? = null

    // Survives the process being killed while the save dialog is in front.
    private var pendingDownload: File? = savedState?.getString(STATE_DOWNLOAD)?.let(::File)
    private val io = Executors.newSingleThreadExecutor()

    private val pickFiles = activity.registerForActivityResult(StartActivityForResult()) { result ->
        val data = result.data
        val clip = data?.clipData
        val uris = when {
            result.resultCode != Activity.RESULT_OK -> null
            clip != null -> Array(clip.itemCount) { clip.getItemAt(it).uri }
            else -> data?.data?.let { arrayOf(it) }
        }
        uploadCallback?.onReceiveValue(uris)
        uploadCallback = null
    }

    private val createDocument = activity.registerForActivityResult(CreateNamedDocument()) { target ->
        val source = pendingDownload
        pendingDownload = null
        when {
            source == null -> Unit
            target == null -> source.delete()
            else -> copyTo(source, target)
        }
    }

    fun saveState(state: Bundle) {
        pendingDownload?.let { state.putString(STATE_DOWNLOAD, it.path) }
    }

    fun close() {
        uploadCallback?.onReceiveValue(null)
        uploadCallback = null
        io.shutdown()
    }

    fun chooseFiles(callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        uploadCallback?.onReceiveValue(null)
        uploadCallback = null
        if (params.mode == MODE_OPEN_FOLDER) {
            toast(R.string.folder_upload_unsupported)
            return false
        }
        val mimeTypes = mimeTypesFor(params.acceptTypes)
        val intent = Intent(Intent.ACTION_GET_CONTENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mimeTypes.singleOrNull() ?: "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
        if (mimeTypes.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
        return try {
            pickFiles.launch(intent)
            uploadCallback = callback
            true
        } catch (_: ActivityNotFoundException) {
            toast(R.string.no_file_picker)
            false
        }
    }

    /** Decodes a download posted by bridge.js and asks where to save it. */
    fun saveDownload(name: String, mime: String, base64: String) {
        if (pendingDownload != null) return
        val file = File.createTempFile("download", null, activity.cacheDir)
        pendingDownload = file
        io.execute {
            val staged = try {
                file.writeBytes(Base64.decode(base64, Base64.DEFAULT))
                true
            } catch (_: IOException) {
                false
            } catch (_: IllegalArgumentException) {
                false
            }
            activity.runOnUiThread { if (staged) askWhereToSave(name, mime) else failDownload() }
        }
    }

    private fun askWhereToSave(name: String, mime: String) {
        if (activity.isDestroyed) return
        try {
            createDocument.launch(CreateNamedDocument.Request(name, mime))
        } catch (_: ActivityNotFoundException) {
            failDownload()
        }
    }

    private fun failDownload() {
        pendingDownload?.delete()
        pendingDownload = null
        toast(R.string.download_failed)
    }

    private fun copyTo(source: File, target: Uri) {
        io.execute {
            val message = try {
                val output = activity.contentResolver.openOutputStream(target) ?: throw IOException("no stream")
                output.use { sink -> source.inputStream().use { it.copyTo(sink) } }
                R.string.download_saved
            } catch (_: IOException) {
                R.string.download_failed
            } finally {
                source.delete()
            }
            activity.runOnUiThread { toast(message) }
        }
    }

    private fun toast(message: Int) {
        Toast.makeText(activity.applicationContext, message, Toast.LENGTH_LONG).show()
    }

    private class CreateNamedDocument : ActivityResultContract<CreateNamedDocument.Request, Uri?>() {
        data class Request(val name: String, val mime: String)

        override fun createIntent(context: Context, input: Request): Intent =
            Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(input.mime)
                .putExtra(Intent.EXTRA_TITLE, input.name)

        override fun parseResult(resultCode: Int, intent: Intent?): Uri? =
            intent?.data.takeIf { resultCode == Activity.RESULT_OK }
    }

    private companion object {
        const val STATE_DOWNLOAD = "pendingDownload"

        /** FileChooserParams.MODE_OPEN_FOLDER, sent for `webkitdirectory` but not public on every API level. */
        const val MODE_OPEN_FOLDER = 2

        /** `accept` mixes MIME types and extensions; an unknown extension means "any file". */
        fun mimeTypesFor(acceptTypes: Array<String>): List<String> {
            val tokens = acceptTypes.flatMap { it.split(',') }.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
            val types = tokens.map { token ->
                if (token.startsWith('.')) {
                    MimeTypeMap.getSingleton().getMimeTypeFromExtension(token.drop(1))
                } else {
                    token
                }
            }
            return if (types.any { it == null }) emptyList() else types.filterNotNull().distinct()
        }
    }
}
