package kr.onnuriway.camerastudy;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Matrix;
import android.graphics.PointF;
import android.graphics.Rect;
import android.graphics.RectF;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.TotalCaptureResult;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Size;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.PopupMenu;
import android.widget.TextView;
import androidx.activity.ComponentActivity;
import androidx.annotation.OptIn;
import androidx.camera.camera2.interop.ExperimentalCamera2Interop;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.camera.camera2.interop.Camera2Interop;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraState;
import androidx.camera.core.FocusMeteringAction;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageCapture;
import androidx.camera.core.ImageCaptureException;
import androidx.camera.core.Preview;
import androidx.camera.core.TorchState;
import androidx.camera.core.UseCaseGroup;
import androidx.camera.core.ZoomState;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.mlkit.vision.MlKitAnalyzer;
import androidx.camera.view.PreviewView;
import androidx.lifecycle.Lifecycle;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.mlkit.vision.barcode.BarcodeScanner;
import com.google.mlkit.vision.barcode.BarcodeScannerOptions;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public final class FocusActivity extends ComponentActivity {
    private static final String AIM = "읽고 싶은 글씨나 바코드를 비춰 주세요.";
    private final ExecutorService analysisThread = Executors.newSingleThreadExecutor();
    private final PackageReading tracker = new PackageReading();
    private final ActivityResultLauncher<String> permission = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(), granted -> {
                if (granted) startCamera(); else permissionHelp();
            });
    private PreviewView preview;
    private ReadingOverlay overlay;
    private TextView reading, notice, diagnostics;
    private View diagnosticPanel;
    private Button copyInfo;
    private Button retry, save, torch, lensButton;
    private Button[] zoom;
    private ProcessCameraProvider provider;
    private Camera camera;
    private ImageCapture capture;
    private TextRecognizer textReader;
    private BarcodeScanner barcodeReader;
    private List<RearLens> lenses = List.of(RearLens.AUTO);
    private RearLens requested = RearLens.AUTO;
    private PointF target;
    private int generation;
    private String facts = "렌즈 응답 대기";
    private boolean saving;
    private boolean returningPhoto;
    private boolean ready;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.focus_camera);
        View screen = findViewById(R.id.screen);
        screen.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        preview = findViewById(R.id.preview);
        preview.setScaleType(PreviewView.ScaleType.FIT_CENTER);
        preview.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        overlay = findViewById(R.id.overlay);
        reading = findViewById(R.id.reading);
        notice = findViewById(R.id.notice);
        diagnostics = findViewById(R.id.diagnostics);
        diagnosticPanel = findViewById(R.id.diagnostic_panel);
        copyInfo = findViewById(R.id.copy_info);
        retry = findViewById(R.id.retry);
        save = findViewById(R.id.save);
        torch = findViewById(R.id.torch);
        lensButton = findViewById(R.id.lens);
        zoom = new Button[]{findViewById(R.id.zoom1), findViewById(R.id.zoom2), findViewById(R.id.zoom3)};
        setReady(false);
        for (int i = 0; i < zoom.length; i++) {
            float ratio = i + 1;
            zoom[i].setOnClickListener(v -> { if (camera != null) {
                clearReading();
                observe(camera.getCameraControl().setZoomRatio(ratio), generation, "카메라 배율을 바꾸지 못했어요.");
            }});
        }
        torch.setOnClickListener(v -> {
            if (camera == null) return;
            boolean enabled = Integer.valueOf(TorchState.ON).equals(camera.getCameraInfo().getTorchState().getValue());
            observe(camera.getCameraControl().enableTorch(!enabled), generation, "손전등을 바꾸지 못했어요.");
        });
        lensButton.setOnClickListener(v -> chooseLens());
        findViewById(R.id.info).setOnClickListener(v -> {
            diagnosticPanel.setVisibility(diagnosticPanel.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
            updateDiagnostics();
        });
        copyInfo.setOnClickListener(v -> {
            getSystemService(ClipboardManager.class).setPrimaryClip(
                    ClipData.newPlainText("급식길 렌즈 정보", diagnostics.getText()));
            notice("렌즈 정보를 복사했어요.");
        });
        returningPhoto = Intent.ACTION_GET_CONTENT.equals(getIntent().getAction());
        if (returningPhoto) {
            if (!DraftPhotoProvider.acceptsJpeg(getIntent())) { finish(); return; }
            save.setText(R.string.return_photo);
            findViewById(R.id.return_hint).setVisibility(View.VISIBLE);
        }
        save.setOnClickListener(v -> savePhoto());
        preview.setOnTouchListener((v, event) -> {
            if (event.getActionMasked() == MotionEvent.ACTION_UP) {
                target = new PointF(event.getX(), event.getY());
                v.performClick();
            }
            return true;
        });
        preview.setOnClickListener(v -> focus());
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) startCamera();
        else permission.launch(Manifest.permission.CAMERA);
    }

    private void permissionHelp() {
        reading.setText("포장을 비추려면 카메라 권한이 필요해요.");
        boolean canAsk = shouldShowRequestPermissionRationale(Manifest.permission.CAMERA);
        retry.setText(canAsk ? "카메라 권한 허용" : "앱 권한 설정 열기");
        retry.setVisibility(View.VISIBLE);
        retry.setOnClickListener(v -> {
            if (canAsk) permission.launch(Manifest.permission.CAMERA);
            else startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", getPackageName(), null)));
        });
    }

    @Override protected void onResume() {
        super.onResume();
        if (retry != null && camera == null && retry.getVisibility() == View.VISIBLE &&
                checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) startCamera();
    }

    private void startCamera() {
        retry.setVisibility(View.GONE);
        int version = ++generation;
        ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(this);
        future.addListener(() -> {
            if (version != generation || isDestroyed()) return;
            try {
                provider = future.get();
                lenses = RearLens.available(provider, getSystemService(CameraManager.class));
                lensButton.setVisibility(lenses.size() > 1 ? View.VISIBLE : View.GONE);
                if (textReader == null) {
                    textReader = TextRecognition.getClient(new KoreanTextRecognizerOptions.Builder().build());
                    barcodeReader = BarcodeScanning.getClient(new BarcodeScannerOptions.Builder()
                            .setBarcodeFormats(Barcode.FORMAT_EAN_13, Barcode.FORMAT_EAN_8, Barcode.FORMAT_UPC_A,
                                    Barcode.FORMAT_UPC_E, Barcode.FORMAT_ITF, Barcode.FORMAT_CODE_128).build());
                }
                preview.post(() -> { if (version == generation && !isDestroyed()) bind(requested); });
            } catch (Exception error) {
                cameraError("후면 카메라를 열지 못했어요.");
            }
        }, getMainExecutor());
    }

    private void chooseLens() {
        PopupMenu select = new PopupMenu(this, lensButton);
        for (int i = 0; i < lenses.size(); i++) {
            RearLens lens = lenses.get(i);
            select.getMenu().add(0, i, i, lens.label()).setCheckable(true).setChecked(lens.equals(requested));
        }
        select.setOnMenuItemClickListener(item -> { bind(lenses.get(item.getItemId())); return true; });
        select.show();
    }

    @OptIn(markerClass = ExperimentalCamera2Interop.class)
    private void bind(RearLens lens) {
        int version = ++generation;
        if (camera != null) {
            camera.getCameraInfo().getZoomState().removeObservers(this);
            camera.getCameraInfo().getTorchState().removeObservers(this);
            camera.getCameraInfo().getCameraState().removeObservers(this);
        }
        provider.unbindAll();
        camera = null;
        capture = null;
        setReady(false);
        target = null;
        overlay.meter(null);
        clearReading();
        notice("");
        facts = "렌즈 응답 대기";
        updateDiagnostics();
        try {
            int rotation = preview.getDisplay().getRotation();
            Preview.Builder builder = new Preview.Builder().setTargetRotation(rotation);
            new Camera2Interop.Extender<>(builder).setSessionCaptureCallback(new CameraCaptureSession.CaptureCallback() {
                private long lastMetadata;
                @Override public void onCaptureCompleted(CameraCaptureSession session, CaptureRequest request, TotalCaptureResult result) {
                    long now = SystemClock.elapsedRealtime();
                    if (now - lastMetadata < 350) return;
                    lastMetadata = now;
                    String detail = lens.captureDetails(result);
                    runOnUiThread(() -> { if (version == generation && !detail.equals(facts)) {
                        facts = detail;
                        updateDiagnostics();
                    }});
                }
            });
            Preview live = builder.build();
            live.setSurfaceProvider(preview.getSurfaceProvider());
            ImageAnalysis analysis = new ImageAnalysis.Builder().setTargetRotation(rotation)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setResolutionSelector(new ResolutionSelector.Builder()
                            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
                            .setResolutionStrategy(new ResolutionStrategy(new Size(1440, 1080),
                                    ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build()).build();
            analysis.setAnalyzer(analysisThread, new MlKitAnalyzer(List.of(textReader, barcodeReader),
                    ImageAnalysis.COORDINATE_SYSTEM_SENSOR, getMainExecutor(), result -> {
                        if (version == generation && getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED))
                            display(result);
                    }));
            ImageCapture still = new ImageCapture.Builder().setTargetRotation(rotation)
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY).build();
            UseCaseGroup.Builder group = new UseCaseGroup.Builder().addUseCase(live).addUseCase(analysis).addUseCase(still);
            if (preview.getViewPort() != null) group.setViewPort(preview.getViewPort());
            camera = provider.bindToLifecycle(this, lens.selector(), group.build());
            requested = lens;
            capture = still;
            camera.getCameraInfo().getZoomState().observe(this, state -> {
                if (version == generation) updateZoom(state);
            });
            camera.getCameraInfo().getTorchState().observe(this, on -> torch.setText(
                    Integer.valueOf(TorchState.ON).equals(on) ? "조명 끄기" : "손전등"));
            camera.getCameraInfo().getCameraState().observe(this, state -> {
                if (version != generation || state == null) return;
                if (state.getType() == CameraState.Type.OPEN && state.getError() == null) {
                    setReady(true);
                    retry.setVisibility(View.GONE);
                } else {
                    setReady(false);
                    if (state.getError() != null) cameraError("이 렌즈에서 카메라를 열지 못했어요.");
                }
            });
        } catch (RuntimeException unsupported) {
            if (!lens.equals(RearLens.AUTO)) {
                bind(RearLens.AUTO);
                notice("이 렌즈로 촬영할 수 없어 후면 자동으로 열었어요.");
            } else cameraError("후면 촬영을 시작할 수 없어요.");
        }
    }

    private void cameraError(String message) {
        setReady(false);
        reading.setText(message);
        retry.setVisibility(View.VISIBLE);
        retry.setText("후면 카메라 다시 열기");
        retry.setOnClickListener(v -> { requested = RearLens.AUTO; startCamera(); });
    }

    private void focus() {
        if (camera == null) return;
        if (target == null) target = new PointF(preview.getWidth() / 2f, preview.getHeight() / 2f);
        clearReading();
        overlay.meter(target);
        var pointOnSensor = preview.getMeteringPointFactory().createPoint(target.x, target.y);
        var focusOnly = new FocusMeteringAction.Builder(pointOnSensor, FocusMeteringAction.FLAG_AF).build();
        if (!camera.getCameraInfo().isFocusMeteringSupported(focusOnly)) {
            notice("이 렌즈는 지점 초점을 제공하지 않아요. 누른 곳의 글씨를 읽습니다.");
            return;
        }
        var action = new FocusMeteringAction.Builder(pointOnSensor, FocusMeteringAction.FLAG_AF | FocusMeteringAction.FLAG_AE)
                .setAutoCancelDuration(3, TimeUnit.SECONDS).build();
        int version = generation;
        PointF point = target;
        var result = camera.getCameraControl().startFocusAndMetering(action);
        notice("누른 곳에 초점을 맞추고 있어요.");
        result.addListener(() -> {
            if (version != generation || target != point) return;
            try { notice(result.get().isFocusSuccessful() ? "카메라가 초점을 맞췄어요." : "조금 물러나서 다시 눌러 보세요."); }
            catch (Exception e) { notice("초점 요청이 끝나지 않았어요. 다시 눌러 보세요."); }
        }, getMainExecutor());
    }

    private void display(MlKitAnalyzer.Result result) {
        Matrix toView = preview.getSensorToViewTransform();
        if (toView == null) { clearReading(); return; }
        List<PackageReading.Mark> marks = new ArrayList<>();
        Text text = result.getValue(textReader);
        if (text != null) for (Text.TextBlock block : text.getTextBlocks()) {
            for (Text.Line line : block.getLines()) addMark(marks, line.getText(), line.getBoundingBox(), false, toView);
        }
        List<Barcode> codes = result.getValue(barcodeReader);
        if (codes != null) for (Barcode code : codes) addMark(marks, code.getRawValue(), code.getBoundingBox(), true, toView);
        float x = target == null ? preview.getWidth() / 2f : target.x;
        float y = target == null ? preview.getHeight() / 2f : target.y;
        var picked = PackageReading.nearest(marks, x, y, preview.getWidth(), preview.getHeight());
        boolean wasStable = tracker.stable();
        boolean stable = tracker.observe(picked, TimeUnit.NANOSECONDS.toMillis(result.getTimestamp()));
        overlay.show(picked == null ? null : picked.bounds(), stable);
        if (stable) {
            String label = (picked.barcode() ? "바코드  " : "") + picked.text();
            if (!label.contentEquals(reading.getText())) reading.setText(label);
            if (!wasStable) preview.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
        } else {
            boolean failed = result.getThrowable(textReader) != null && result.getThrowable(barcodeReader) != null;
            String hint = failed ? "이번 장면을 읽지 못했어요. 다른 면을 비춰 보세요." : AIM;
            if (!hint.contentEquals(reading.getText())) reading.setText(hint);
        }
    }

    private static void addMark(List<PackageReading.Mark> marks, String text, Rect raw, boolean barcode, Matrix toView) {
        if (raw == null || text == null || text.trim().isEmpty()) return;
        RectF rect = new RectF(raw);
        toView.mapRect(rect);
        marks.add(new PackageReading.Mark(text.trim(), rect, barcode));
    }

    private void clearReading() {
        tracker.observe(null, 0);
        overlay.show(null, false);
        reading.setText(AIM);
    }

    private void observe(ListenableFuture<Void> future, int version, String failure) {
        future.addListener(() -> {
            if (version != generation) return;
            try { future.get(); } catch (Exception e) { notice(failure); }
        }, getMainExecutor());
    }

    private void setReady(boolean value) {
        ready = value;
        save.setEnabled(ready && !saving);
        torch.setEnabled(ready && camera != null && camera.getCameraInfo().hasFlashUnit());
        updateZoom(camera == null ? null : camera.getCameraInfo().getZoomState().getValue());
    }

    private void updateZoom(ZoomState state) {
        for (int i = 0; i < zoom.length; i++) {
            float ratio = i + 1;
            boolean selected = ready && state != null && Math.abs(state.getZoomRatio() - ratio) < .025f;
            zoom[i].setEnabled(ready && state != null && RearLens.canZoom(ratio, state.getMinZoomRatio(), state.getMaxZoomRatio()));
            zoom[i].setSelected(selected);
            zoom[i].setStateDescription(selected ? "현재 배율" : null);
            zoom[i].setTextColor(selected ? 0xFF83F4D1 : zoom[i].isEnabled() ? 0xFFFFFFFF : 0xFF77838A);
        }
        updateDiagnostics();
    }

    private void updateDiagnostics() {
        if (diagnosticPanel.getVisibility() != View.VISIBLE) return;
        ZoomState z = camera == null ? null : camera.getCameraInfo().getZoomState().getValue();
        String report = facts;
        if (z != null) report += String.format(Locale.KOREA, "\n선택 %.2f× · 지원 %.2f~%.2f×",
                z.getZoomRatio(), z.getMinZoomRatio(), z.getMaxZoomRatio());
        if (!report.contentEquals(diagnostics.getText())) diagnostics.setText(report);
        copyInfo.setEnabled(ready && z != null);
    }

    private void notice(String message) {
        notice.setText(message);
        notice.setVisibility(message.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void savePhoto() {
        if (capture == null || saving) return;
        saving = true;
        save.setEnabled(false);
        File draft;
        try { draft = returningPhoto ? DraftPhotoProvider.newPhoto(this) : null; }
        catch (IOException error) { finishSave("사진을 준비하지 못했어요. 저장 공간을 확인해 주세요."); return; }
        var output = draft == null ? albumOutput() : new ImageCapture.OutputFileOptions.Builder(draft).build();
        capture.takePicture(output, getMainExecutor(), new ImageCapture.OnImageSavedCallback() {
            @Override public void onImageSaved(ImageCapture.OutputFileResults result) {
                if (draft != null) returnPhoto(draft);
                else finishSave("앨범의 ‘급식길’에 저장했어요.");
            }
            @Override public void onError(ImageCaptureException error) {
                if (draft != null) draft.delete();
                finishSave("저장하지 못했어요. 다시 촬영해 주세요.");
            }
        });
    }

    void returnPhoto(File draft) {
        if (isFinishing() || isDestroyed()) { draft.delete(); return; }
        try {
            setResult(RESULT_OK, DraftPhotoProvider.result(this, draft));
            finish();
        } catch (IllegalArgumentException | SecurityException error) {
            draft.delete();
            finishSave("사진을 전달하지 못했어요. 다시 촬영해 주세요.");
        }
    }

    private ImageCapture.OutputFileOptions albumOutput() {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, "급식길-" + System.currentTimeMillis() + ".jpg");
        values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/급식길");
        return new ImageCapture.OutputFileOptions.Builder(getContentResolver(),
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values).build();
    }

    private void finishSave(String message) {
        saving = false;
        if (isDestroyed()) return;
        save.setEnabled(ready && capture != null);
        notice(message);
    }

    @Override protected void onStop() {
        super.onStop();
        target = null;
        overlay.meter(null);
        if (retry.getVisibility() != View.VISIBLE) clearReading();
    }

    @Override protected void onDestroy() {
        generation++;
        if (provider != null) provider.unbindAll();
        if (textReader != null) textReader.close();
        if (barcodeReader != null) barcodeReader.close();
        analysisThread.shutdown();
        super.onDestroy();
    }
}
