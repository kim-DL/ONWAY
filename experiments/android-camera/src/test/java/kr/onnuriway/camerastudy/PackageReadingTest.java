package kr.onnuriway.camerastudy;

import static org.junit.Assert.*;
import android.graphics.RectF;
import android.hardware.camera2.CaptureResult;
import android.hardware.camera2.CameraCharacteristics;
import java.util.List;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34, manifest = Config.NONE)
public class PackageReadingTest {
    private PackageReading.Mark line(String text, float left, float top, float right, float bottom) {
        return new PackageReading.Mark(text, new RectF(left, top, right, bottom), false);
    }

    @Test public void identifiesTheTappedPrintedLineAndIgnoresTheOtherPackage() {
        var brand = line("별뜰 감자만두", 80, 110, 270, 143);
        var net = line("내용량 750 g", 100, 180, 240, 205);
        var shelf = line("다른 상자", 310, 380, 385, 410);
        var outside = line("잘린 글자", -100, -60, -15, -12);
        var marks = List.of(brand, net, shelf, outside);
        assertSame(net, PackageReading.nearest(marks, 165, 194, 400, 600));
        assertSame(brand, PackageReading.nearest(marks, 166, 128, 400, 600));
        assertNull(PackageReading.nearest(marks, 5, 585, 400, 600));
    }

    @Test public void prefersTheLineUnderTheFingerEvenWhenAdjacentFinePrintHasACloserCentre() {
        var wide = line("제조원 별뜰식품 / 내용량 750 g", 0, 80, 300, 102);
        var other = line("알레르기", 0, 103, 30, 125);
        assertSame(wide, PackageReading.nearest(List.of(other, wide), 12, 101, 380, 500));
    }

    @Test public void requiresTwoFreshMatchingReadingsAtTheSamePlace() {
        var tracker = new PackageReading();
        var weight = line("750 g", 50, 90, 120, 115);
        assertFalse(tracker.observe(weight, 200));
        assertFalse(tracker.observe(weight, 200));
        assertTrue(tracker.observe(weight, 450));
        assertFalse(tracker.observe(line("750 g", 150, 180, 240, 204), 710));
        assertFalse(tracker.observe(null, 1010));
        assertFalse(tracker.observe(weight, 1250));
        assertFalse(tracker.observe(weight, 3750));
        assertFalse(tracker.observe(new PackageReading.Mark("750 g", weight.bounds(), true), 3850));
    }

    @Test public void onlyShowsACloseFocusDistanceWhenTheLensProvidesPhysicalUnits() {
        assertEquals(" · 약 10 cm부터", RearLens.focusRange(10f, CameraCharacteristics.LENS_INFO_FOCUS_DISTANCE_CALIBRATION_APPROXIMATE));
        assertEquals("", RearLens.focusRange(10f, CameraCharacteristics.LENS_INFO_FOCUS_DISTANCE_CALIBRATION_UNCALIBRATED));
        assertEquals(" · 고정 초점", RearLens.focusRange(0f, null));
        assertEquals("", RearLens.focusRange(null, null));
    }

    @Test public void reportsOnlyAvailableZoomAndDistinguishesSearchingFromFocused() {
        assertFalse(RearLens.canZoom(2, 1, 1));
        assertFalse(RearLens.canZoom(3, 1, 2.5f));
        assertTrue(RearLens.canZoom(2, .6f, 3));
        assertEquals("초점 맞음", RearLens.focusStatus(CaptureResult.CONTROL_AF_STATE_FOCUSED_LOCKED));
        assertEquals("초점 탐색 중", RearLens.focusStatus(CaptureResult.CONTROL_AF_STATE_PASSIVE_SCAN));
        assertEquals("초점 미확보", RearLens.focusStatus(CaptureResult.CONTROL_AF_STATE_NOT_FOCUSED_LOCKED));
        assertEquals("초점 상태 미제공", RearLens.focusStatus(null));
    }
}
