package kr.onnuriway.camerastudy;

import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureResult;
import android.hardware.camera2.TotalCaptureResult;
import android.os.Build;
import androidx.annotation.OptIn;
import androidx.camera.camera2.interop.Camera2CameraInfo;
import androidx.camera.camera2.interop.ExperimentalCamera2Interop;
import androidx.camera.core.CameraInfo;
import androidx.camera.core.CameraSelector;
import androidx.camera.lifecycle.ProcessCameraProvider;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

@OptIn(markerClass = ExperimentalCamera2Interop.class)
record RearLens(String logical, String physical, String label) {
    static final RearLens AUTO = new RearLens("", "", "후면 자동");

    CameraSelector selector() {
        if (this.equals(AUTO)) return CameraSelector.DEFAULT_BACK_CAMERA;
        CameraSelector.Builder builder = new CameraSelector.Builder()
                .requireLensFacing(CameraSelector.LENS_FACING_BACK)
                .addCameraFilter(infos -> {
                    List<CameraInfo> matches = new ArrayList<>();
                    for (CameraInfo info : infos) {
                        if (logical.equals(Camera2CameraInfo.from(info).getCameraId())) matches.add(info);
                    }
                    return matches;
                });
        if (!physical.isEmpty()) builder.setPhysicalCameraId(physical);
        return builder.build();
    }

    static List<RearLens> available(ProcessCameraProvider provider, CameraManager manager) {
        List<RearLens> choices = new ArrayList<>();
        choices.add(AUTO);
        for (CameraInfo info : provider.getAvailableCameraInfos()) {
            if (info.getLensFacing() != CameraSelector.LENS_FACING_BACK) continue;
            String parent = Camera2CameraInfo.from(info).getCameraId();
            try {
                CameraCharacteristics group = manager.getCameraCharacteristics(parent);
                choices.add(new RearLens(parent, "", description("후면", parent, group)));
                for (String child : new java.util.TreeSet<>(group.getPhysicalCameraIds())) {
                    if (child.equals(parent)) continue;
                    try {
                        choices.add(new RearLens(parent, child, description("개별 렌즈", child,
                                manager.getCameraCharacteristics(child))));
                    } catch (CameraAccessException | IllegalArgumentException ignored) {
                        // The camera can still be used as a logical group.
                    }
                }
            } catch (CameraAccessException | IllegalArgumentException ignored) {
                // Keep the automatic rear selector if this camera's details are unavailable.
            }
        }
        // A single exposed rear camera without physical alternatives is already the default.
        return choices.size() == 2 ? List.of(AUTO) : choices;
    }

    private static String description(String type, String id, CameraCharacteristics c) {
        float[] lengths = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
        return type + " " + id + (lengths == null || lengths.length == 0 ? ""
                : String.format(Locale.KOREA, " · %.1f mm", lengths[0]))
                + focusRange(c.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE),
                        c.get(CameraCharacteristics.LENS_INFO_FOCUS_DISTANCE_CALIBRATION));
    }

    static String focusRange(Float diopters, Integer calibration) {
        if (diopters == null || !Float.isFinite(diopters) || diopters < 0) return "";
        if (diopters == 0) return " · 고정 초점";
        if (calibration == null || (calibration != CameraCharacteristics.LENS_INFO_FOCUS_DISTANCE_CALIBRATION_CALIBRATED
                && calibration != CameraCharacteristics.LENS_INFO_FOCUS_DISTANCE_CALIBRATION_APPROXIMATE)) return "";
        return String.format(Locale.KOREA, " · 약 %.0f cm부터", 100f / diopters);
    }

    String captureDetails(TotalCaptureResult group) {
        CaptureResult source = group;
        String active = group.get(CaptureResult.LOGICAL_MULTI_CAMERA_ACTIVE_PHYSICAL_ID);
        if (!physical.isEmpty()) {
            // A pinned output can differ from the camera driving the logical stream.
            source = Build.VERSION.SDK_INT >= 31
                    ? group.getPhysicalCameraTotalResults().get(physical)
                    : group.getPhysicalCameraResults().get(physical);
            if (source == null) return label + "\n개별 렌즈의 초점 상태 미제공";
            active = physical;
        }
        Float ratio = source.get(CaptureResult.CONTROL_ZOOM_RATIO);
        Float focal = source.get(CaptureResult.LENS_FOCAL_LENGTH);
        return label + " · " + focusStatus(source.get(CaptureResult.CONTROL_AF_STATE))
                + "\n렌즈 ID " + (active == null ? "미제공" : active)
                + (ratio == null ? "" : String.format(Locale.KOREA, " · %.2f×", ratio))
                + (focal == null ? "" : String.format(Locale.KOREA, " · %.1f mm", focal));
    }

    static boolean canZoom(float ratio, float min, float max) { return ratio >= min && ratio <= max; }

    static String focusStatus(Integer state) {
        if (state == null) return "초점 상태 미제공";
        return switch (state) {
            case CaptureResult.CONTROL_AF_STATE_ACTIVE_SCAN, CaptureResult.CONTROL_AF_STATE_PASSIVE_SCAN -> "초점 탐색 중";
            case CaptureResult.CONTROL_AF_STATE_FOCUSED_LOCKED, CaptureResult.CONTROL_AF_STATE_PASSIVE_FOCUSED -> "초점 맞음";
            case CaptureResult.CONTROL_AF_STATE_NOT_FOCUSED_LOCKED, CaptureResult.CONTROL_AF_STATE_PASSIVE_UNFOCUSED -> "초점 미확보";
            default -> "초점 대기";
        };
    }
}
