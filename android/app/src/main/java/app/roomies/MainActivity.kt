package app.roomies

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File

/**
 * Roomies as its own app: a full-screen WebView locked to the Roomies server.
 *
 * Nothing from the web app is bundled; every load comes from the server, so code changes there
 * show up here without a new APK. Links off the Roomies origin open in other apps, so this
 * can't be used as a general browser.
 */
class MainActivity : Activity() {

    private val home: Uri = Uri.parse(BuildConfig.ROOMIES_URL)
    private lateinit var web: WebView

    private var filePicked: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null
    private var backgroundedAt = 0L

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        // WebView ignores its own padding, so the insets go on a container around it.
        val root = FrameLayout(this).apply { addView(web) }
        setContentView(root)

        // Android 15+ draws edge to edge; keep the page clear of the status bar, nav bar and keyboard.
        root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsets.CONSUMED
        }

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            setSupportMultipleWindows(false) // target="_blank" loads in place (or goes out, below)
        }
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        web.setDownloadListener { url, userAgent, disposition, mime, _ -> download(url, userAgent, disposition, mime) }

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) web.loadUrl(home.toString())
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onStop() {
        super.onStop()
        backgroundedAt = SystemClock.elapsedRealtime()
    }

    override fun onStart() {
        super.onStart()
        // A page left open in memory would keep running old code; reload after a real absence.
        if (backgroundedAt != 0L && SystemClock.elapsedRealtime() - backgroundedAt > RELOAD_AFTER_MS) web.reload()
    }

    @Deprecated("Still the simplest back handling for a single WebView")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }

    private fun isRoomies(uri: Uri) = uri.scheme == home.scheme && uri.host == home.host && uri.port == home.port

    private fun openElsewhere(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "No app can open that link", Toast.LENGTH_SHORT).show()
        }
    }

    private fun download(url: String, userAgent: String, disposition: String?, mime: String?) {
        val name = URLUtil.guessFileName(url, disposition, mime)
        val req = DownloadManager.Request(Uri.parse(url))
            .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
            .addRequestHeader("User-Agent", userAgent)
            .setMimeType(mime)
            .setTitle(name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        getSystemService(DownloadManager::class.java).enqueue(req)
        Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (isRoomies(request.url)) return false
            openElsewhere(request.url)
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            // The service worker serves the cached app when it can; this is only reached when it can't.
            view.loadDataWithBaseURL(null, offlinePage(error.description.toString()), "text/html", "utf-8", null)
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(
            view: WebView,
            callback: ValueCallback<Array<Uri>>,
            params: FileChooserParams,
        ): Boolean {
            filePicked?.onReceiveValue(null)
            filePicked = callback

            // Offer the camera next to the gallery for receipt photos.
            val extras = mutableListOf<Intent>()
            if (params.acceptTypes.any { it.isBlank() || it.startsWith("image/") }) {
                val dir = File(cacheDir, "camera").apply { mkdirs() }
                val photo = File.createTempFile("receipt", ".jpg", dir)
                val uri = FileProvider.getUriForFile(this@MainActivity, "app.roomies.files", photo)
                cameraUri = uri
                extras += Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                    .putExtra(MediaStore.EXTRA_OUTPUT, uri)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(params.createIntent(), null)
                .putExtra(Intent.EXTRA_INITIAL_INTENTS, extras.toTypedArray())
            return try {
                startActivityForResult(chooser, PICK_FILE)
                true
            } catch (_: ActivityNotFoundException) {
                filePicked = null
                false
            }
        }
    }

    @Deprecated("Activity result API needs AndroidX activity; this is the only result we handle")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_FILE) return
        val picked = WebChromeClient.FileChooserParams.parseResult(resultCode, data)
        val result = when {
            picked != null -> picked
            // The camera app returns no data; the photo is at the URI we gave it.
            resultCode == RESULT_OK -> cameraUri?.let { arrayOf(it) }
            else -> null
        }
        filePicked?.onReceiveValue(result)
        filePicked = null
        cameraUri = null
    }

    private fun offlinePage(reason: String) = """
        <!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>
          :root { color-scheme: light dark; }
          body { font: 16px system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; text-align: center; padding: 24px; box-sizing: border-box; }
          a { display: inline-block; margin-top: 16px; padding: 10px 20px; border-radius: 8px; background: #604be4; color: #fff; text-decoration: none; }
          small { opacity: .6; }
        </style>
        <div>
          <h2>Can't reach Roomies</h2>
          <p>Check that Tailscale is connected and the Mac mini is awake.</p>
          <small>${android.text.Html.escapeHtml(reason)}</small><br>
          <a href="${home}">Try again</a>
        </div>
    """.trimIndent()

    companion object {
        private const val PICK_FILE = 1
        private const val RELOAD_AFTER_MS = 5 * 60_000L
    }
}
