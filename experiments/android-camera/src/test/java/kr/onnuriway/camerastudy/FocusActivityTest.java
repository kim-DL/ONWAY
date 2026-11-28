package kr.onnuriway.camerastudy;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.provider.Settings;
import android.view.View;
import android.widget.TextView;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class FocusActivityTest {
    @Test public void requestsOnlyTheCameraAndKeepsCaptureControlsOffUntilItOpens() {
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class).setup()) {
            var activity = lifecycle.get();
            var request = shadowOf(activity).getLastRequestedPermission();
            assertArrayEquals(new String[]{Manifest.permission.CAMERA}, request.requestedPermissions);
            for (int control : new int[]{R.id.zoom1, R.id.zoom2, R.id.zoom3, R.id.torch, R.id.save}) {
                assertFalse(activity.findViewById(control).isEnabled());
            }
        }
    }

    @Test @Config(qualifiers = "land") public void keepsTheLivePreviewVisibleWhenLensDetailsAreOpenInLandscape() {
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class).setup()) {
            var activity = lifecycle.get();
            activity.findViewById(R.id.info).performClick();
            View screen = activity.findViewById(R.id.screen);
            float density = activity.getResources().getDisplayMetrics().density;
            int width = Math.round(640 * density);
            int height = Math.round(270 * density);
            screen.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY));
            screen.layout(0, 0, width, height);
            View frame = activity.findViewById(R.id.viewfinder);
            assertTrue(frame.getWidth() >= width * .45f);
            assertTrue(frame.getHeight() >= height * .8f);
            assertFalse(activity.findViewById(R.id.copy_info).isEnabled());
        }
    }

    @Test public void keepsPermissionHelpWhenReturningFromSettingsWithoutGrantingAccess() {
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class).setup()) {
            var activity = lifecycle.get();
            var request = shadowOf(activity).getLastRequestedPermission();
            activity.onRequestPermissionsResult(request.requestCode, request.requestedPermissions,
                    new int[]{PackageManager.PERMISSION_DENIED});
            assertEquals(View.VISIBLE, activity.findViewById(R.id.retry).getVisibility());
            activity.findViewById(R.id.retry).performClick();
            Intent settings = shadowOf(activity).getNextStartedActivity();
            assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, settings.getAction());
            assertEquals("package:" + activity.getPackageName(), settings.getDataString());
            lifecycle.pause().stop().restart().start().resume();
            TextView message = activity.findViewById(R.id.reading);
            assertTrue(message.getText().toString().contains("카메라 권한"));
            assertFalse(activity.findViewById(R.id.save).isEnabled());
        }
    }
}
