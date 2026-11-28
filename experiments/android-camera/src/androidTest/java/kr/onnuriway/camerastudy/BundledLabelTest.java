package kr.onnuriway.camerastudy;

import static org.junit.Assert.*;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.BitmapFactory;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions;
import java.io.InputStream;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Exercises the bundled native models in the installed app process, without network permission. */
@RunWith(AndroidJUnit4.class)
public class BundledLabelTest {
    @Test public void readsKoreanPrintAndTheExactBarcodeFromTheSamePackage() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        var app = instrumentation.getTargetContext();
        assertEquals(PackageManager.PERMISSION_DENIED, app.getPackageManager().checkPermission(
                Manifest.permission.INTERNET, app.getPackageName()));
        var textReader = TextRecognition.getClient(new KoreanTextRecognizerOptions.Builder().build());
        var barcodeReader = BarcodeScanning.getClient();
        try (InputStream label = instrumentation.getContext().getAssets().open("package-label.png")) {
            var bitmap = BitmapFactory.decodeStream(label);
            var image = InputImage.fromBitmap(bitmap, 0);
            var text = Tasks.await(textReader.process(image), 45, TimeUnit.SECONDS);
            String compact = text.getText().replaceAll("\\s+", "");
            assertTrue(compact, compact.contains("감자만두"));
            assertTrue(compact, compact.contains("내용량750g"));
            var codes = Tasks.await(barcodeReader.process(image), 45, TimeUnit.SECONDS);
            assertTrue(codes.stream().anyMatch(code -> "8801791000192".equals(code.getRawValue())));
        } finally {
            textReader.close();
            barcodeReader.close();
        }
    }
}
