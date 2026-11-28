package kr.onnuriway.camerastudy;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.provider.Settings;
import android.view.View;
import android.widget.TextView;
import java.io.File;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class FocusActivityTest {
    @Test public void labelsCaptureForReturnToTheRequestingApp() {
        var request = new Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE);
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class, request).setup()) {
            var activity = lifecycle.get();
            assertEquals(View.VISIBLE, activity.findViewById(R.id.return_hint).getVisibility());
            assertEquals("촬영 후 돌아가기", ((TextView) activity.findViewById(R.id.save)).getText().toString());
        }
    }

    @Test public void declaresAPhotoSourceAndAPrivateGrantOnlyProvider() throws Exception {
        var request = new Intent(Intent.ACTION_GET_CONTENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class, request).setup()) {
            var activity = lifecycle.get();
            var choices = activity.getPackageManager().queryIntentActivities(request, PackageManager.MATCH_DEFAULT_ONLY);
            assertTrue(choices.stream().anyMatch(choice -> activity.getPackageName().equals(choice.activityInfo.packageName)
                    && (FocusActivity.class.getName().equals(choice.activityInfo.name)
                    || FocusActivity.class.getName().equals(choice.activityInfo.targetActivity))));
            var provider = activity.getPackageManager().getProviderInfo(
                    new ComponentName(activity, DraftPhotoProvider.class), PackageManager.GET_META_DATA);
            assertEquals(activity.getPackageName() + ".draftphotos", provider.authority);
            assertFalse(provider.exported);
            assertTrue(provider.grantUriPermissions);
            assertEquals(R.xml.draft_photo_paths, provider.metaData.getInt("android.support.FILE_PROVIDER_PATHS"));
            assertNull(shadowOf(activity).getResultIntent());
        }
    }

    @Test public void retainsTheCameraWhenTheResultUriCannotBeCreated() throws Exception {
        var request = new Intent(Intent.ACTION_GET_CONTENT).setType("image/jpeg");
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class, request).setup()) {
            var activity = lifecycle.get();
            File unavailable = File.createTempFile("test-", ".jpg", activity.getCacheDir());
            activity.returnPhoto(unavailable);
            assertFalse(activity.isFinishing());
            assertNull(shadowOf(activity).getResultIntent());
            assertFalse(unavailable.exists());
            assertTrue(((TextView) activity.findViewById(R.id.notice)).getText().toString().contains("다시 촬영"));
        }
    }

    @Test public void rejectsNonPhotoRequestsBeforeAskingForCameraAccess() {
        var request = new Intent(Intent.ACTION_GET_CONTENT).setType("*/*")
                .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/png", "application/pdf"});
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class, request).setup()) {
            var activity = lifecycle.get();
            assertTrue(activity.isFinishing());
            assertEquals(Activity.RESULT_CANCELED, shadowOf(activity).getResultCode());
            assertNull(shadowOf(activity).getResultIntent());
            assertNull(shadowOf(activity).getLastRequestedPermission());
        }
        assertFalse(DraftPhotoProvider.acceptsJpeg(new Intent(Intent.ACTION_GET_CONTENT).setType("application/pdf")));
        assertTrue(DraftPhotoProvider.acceptsJpeg(request.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/jpeg"})));
    }

    @Test public void discardsCancelledCaptureAndExpiresOnlyItsOwnOldPhotos() throws Exception {
        var request = new Intent(Intent.ACTION_GET_CONTENT).setType("image/jpeg");
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class, request).setup()) {
            var activity = lifecycle.get();
            File expired = DraftPhotoProvider.newPhoto(activity);
            assertTrue(expired.setLastModified(1L));
            File other = new File(expired.getParentFile(), "keep.txt");
            assertTrue(other.createNewFile());
            assertTrue(other.setLastModified(1L));
            File recent = DraftPhotoProvider.newPhoto(activity);
            assertFalse(expired.exists());
            File late = DraftPhotoProvider.newPhoto(activity);
            activity.finish();
            activity.returnPhoto(late);
            assertNull(shadowOf(activity).getResultIntent());
            assertFalse(late.exists());
            assertTrue(recent.exists());
            assertTrue(other.exists());
        }
    }

    @Test public void requestsOnlyTheCameraAndKeepsCaptureControlsOffUntilItOpens() {
        try (var lifecycle = Robolectric.buildActivity(FocusActivity.class).setup()) {
            var activity = lifecycle.get();
            var request = shadowOf(activity).getLastRequestedPermission();
            assertArrayEquals(new String[]{Manifest.permission.CAMERA}, request.requestedPermissions);
            assertEquals(View.GONE, activity.findViewById(R.id.return_hint).getVisibility());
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
