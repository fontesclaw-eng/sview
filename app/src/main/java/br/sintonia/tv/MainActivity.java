package br.sintonia.tv;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Vídeo nativo (ExoPlayer) embaixo; interface em HTML transparente por cima. */
public class MainActivity extends Activity {

    private static final String PLAYLISTS = "https://iptv-org.github.io/iptv/countries/";
    private static final String DEFAULT_UA =
            "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

    private PlayerView video;
    private WebView ui;
    private ExoPlayer player;
    private String url = "", userAgent = "", referrer = "";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        video = new PlayerView(this);
        video.setUseController(false);
        video.setFocusable(false);
        root.addView(video, new FrameLayout.LayoutParams(-1, -1));

        ui = new WebView(this);
        ui.setBackgroundColor(Color.TRANSPARENT);
        ui.setFocusable(false);
        ui.setVerticalScrollBarEnabled(false);
        ui.setHorizontalScrollBarEnabled(false);
        WebSettings s = ui.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setTextZoom(100);
        ui.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return true; // a interface nunca sai da página local
            }
        });
        ui.addJavascriptInterface(new Bridge(), "Native");
        root.addView(ui, new FrameLayout.LayoutParams(-1, -1));

        setContentView(root);
        root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        ui.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (!url.isEmpty()) startPlayback();
    }

    @Override
    protected void onStop() {
        releasePlayer();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        ui.destroy();
        super.onDestroy();
    }

    // ---------- Controle remoto ----------

    private static String keyName(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_UP: return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN: return "down";
            case KeyEvent.KEYCODE_DPAD_LEFT: return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT: return "right";
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_BUTTON_A: return "ok";
            case KeyEvent.KEYCODE_CHANNEL_UP:
            case KeyEvent.KEYCODE_PAGE_UP: return "chup";
            case KeyEvent.KEYCODE_CHANNEL_DOWN:
            case KeyEvent.KEYCODE_PAGE_DOWN: return "chdown";
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_ESCAPE: return "back";
            default:
        }
        if (code >= KeyEvent.KEYCODE_0 && code <= KeyEvent.KEYCODE_9)
            return String.valueOf(code - KeyEvent.KEYCODE_0);
        if (code >= KeyEvent.KEYCODE_NUMPAD_0 && code <= KeyEvent.KEYCODE_NUMPAD_9)
            return String.valueOf(code - KeyEvent.KEYCODE_NUMPAD_0);
        return null;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        String key = keyName(e.getKeyCode());
        if (key == null) return super.dispatchKeyEvent(e);
        if (e.getAction() == KeyEvent.ACTION_DOWN) {
            boolean repeats = key.equals("up") || key.equals("down");
            if (e.getRepeatCount() == 0 || repeats) js("onKey(" + JSONObject.quote(key) + ")");
        }
        return true;
    }

    private void js(String code) {
        ui.evaluateJavascript("window.onKey&&" + code, null);
    }

    private void send(String type, String data) {
        js("onNative(" + JSONObject.quote(type) + "," + JSONObject.quote(data) + ")");
    }

    // ---------- Vídeo ----------

    private void startPlayback() {
        releasePlayer();
        Map<String, String> headers = new HashMap<>();
        if (!referrer.isEmpty()) headers.put("Referer", referrer);
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent(userAgent.isEmpty() ? DEFAULT_UA : userAgent)
                .setAllowCrossProtocolRedirects(true)
                .setDefaultRequestProperties(headers);

        player = new ExoPlayer.Builder(this)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(http))
                .build();
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int st) {
                if (st == Player.STATE_BUFFERING) send("state", "buffering");
                else if (st == Player.STATE_READY) send("state", "playing");
                else if (st == Player.STATE_ENDED) send("state", "error");
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW && player != null) {
                    player.seekToDefaultPosition();
                    player.prepare();
                    return;
                }
                send("state", "error");
            }
        });

        MediaItem.Builder item = new MediaItem.Builder().setUri(Uri.parse(url));
        String low = url.toLowerCase(Locale.ROOT);
        if (low.contains(".m3u8")) item.setMimeType(MimeTypes.APPLICATION_M3U8);
        else if (low.contains(".mpd")) item.setMimeType(MimeTypes.APPLICATION_MPD);
        video.setPlayer(player);
        player.setMediaItem(item.build());
        player.setPlayWhenReady(true);
        player.prepare();
    }

    private void releasePlayer() {
        if (player == null) return;
        video.setPlayer(null);
        player.release();
        player = null;
    }

    // ---------- Lista de canais ----------

    private static String readAll(InputStream in) throws IOException {
        try (InputStream i = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = i.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }

    /** Baixa a lista; sem internet, usa a última cópia salva. */
    private void loadPlaylist(String country) {
        File cache = new File(getFilesDir(), country + ".m3u");
        String text = null;
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(PLAYLISTS + country + ".m3u").openConnection();
            c.setConnectTimeout(12000);
            c.setReadTimeout(20000);
            try {
                if (c.getResponseCode() == 200) text = readAll(c.getInputStream());
            } finally {
                c.disconnect();
            }
            if (text != null && text.contains("#EXTINF")) {
                try (FileOutputStream f = new FileOutputStream(cache)) {
                    f.write(text.getBytes("UTF-8"));
                }
            } else {
                text = null;
            }
        } catch (IOException ignored) {
        }
        if (text == null && cache.exists()) {
            try {
                text = readAll(new FileInputStream(cache));
            } catch (IOException ignored) {
            }
        }
        final String result = text;
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            if (result == null) send("playlistError", country);
            else js("onNative('playlist'," + JSONObject.quote(result) + "," + JSONObject.quote(country) + ")");
        });
    }

    private class Bridge {
        @JavascriptInterface
        public void play(String u, String ua, String ref) {
            runOnUiThread(() -> {
                if (!u.startsWith("http://") && !u.startsWith("https://")) {
                    send("state", "error");
                    return;
                }
                url = u;
                userAgent = ua;
                referrer = ref;
                startPlayback();
            });
        }

        @JavascriptInterface
        public void playlist(String country) {
            if (country.matches("[a-z]{2}")) new Thread(() -> loadPlaylist(country)).start();
        }

        @JavascriptInterface
        public void exit() {
            runOnUiThread(MainActivity.this::finish);
        }
    }
}
