package kr.onnuriway.camerastudy;

import static org.junit.Assert.*;

import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.DataInputStream;
import java.io.File;
import java.nio.file.Files;
import org.junit.Test;
import org.junit.runner.RunWith;

/** AndroidX FileProvider uses Android's POSIX paths. Exercise the real grant and bytes on Android. */
@RunWith(AndroidJUnit4.class)
public class DraftPhotoTest {
    @Test public void returnsTheUnmodifiedCameraJpegAsOneReadOnlyUri() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        var app = instrumentation.getTargetContext();
        File photo = DraftPhotoProvider.newPhoto(app);
        try (var source = instrumentation.getContext().getAssets().open("package-label.png");
             var output = Files.newOutputStream(photo.toPath())) {
            Bitmap label = BitmapFactory.decodeStream(source);
            try { assertTrue(label.compress(Bitmap.CompressFormat.JPEG, 95, output)); }
            finally { label.recycle(); }
        }
        try {
            Intent result = DraftPhotoProvider.result(app, photo);
            assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, result.getFlags());
            assertEquals("image/jpeg", app.getContentResolver().getType(result.getData()));
            assertEquals("content", result.getData().getScheme());
            assertEquals(app.getPackageName() + ".draftphotos", result.getData().getAuthority());
            assertEquals(result.getData(), result.getClipData().getItemAt(0).getUri());
            byte[] expected = Files.readAllBytes(photo.toPath());
            for (int attempt = 0; attempt < 2; attempt++) {
                try (var incoming = new DataInputStream(app.getContentResolver().openInputStream(result.getData()))) {
                    byte[] actual = new byte[expected.length];
                    incoming.readFully(actual);
                    assertArrayEquals(expected, actual);
                    assertEquals(-1, incoming.read());
                }
            }
            assertThrows(IllegalArgumentException.class, () ->
                    DraftPhotoProvider.result(app, new File(app.getCacheDir(), "unrelated.jpg")));
        } finally { photo.delete(); }
    }
}
