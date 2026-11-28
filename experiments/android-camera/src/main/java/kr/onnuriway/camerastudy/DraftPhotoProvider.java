package kr.onnuriway.camerastudy;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.IOException;
import java.util.concurrent.TimeUnit;

/** Returns only the JPEG the employee just chose to take. */
public final class DraftPhotoProvider extends FileProvider {
    private static final String JPEG = "image/jpeg";

    static boolean acceptsJpeg(Intent request) {
        String type = request.getType();
        if (type == null || !ClipDescription.compareMimeTypes(JPEG, type)) return false;
        String[] formats = request.getStringArrayExtra(Intent.EXTRA_MIME_TYPES);
        if (formats == null) return true;
        for (String format : formats) {
            if (format != null && ClipDescription.compareMimeTypes(JPEG, format)) return true;
        }
        return false;
    }

    static File newPhoto(Context context) throws IOException {
        File directory = new File(context.getCacheDir(), "draft-photos");
        if (!directory.isDirectory() && !directory.mkdir() && !directory.isDirectory()) {
            throw new IOException("촬영할 공간을 열 수 없어요.");
        }
        long cutoff = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(1);
        File[] expired = directory.listFiles(file -> file.isFile() && file.getName().startsWith("package-")
                && file.getName().endsWith(".jpg") && file.lastModified() < cutoff);
        if (expired != null) for (File file : expired) file.delete();
        return File.createTempFile("package-", ".jpg", directory);
    }

    static Intent result(Context context, File photo) {
        Uri uri = getUriForFile(context, context.getPackageName() + ".draftphotos", photo);
        Intent result = new Intent().setDataAndType(uri, JPEG);
        result.setClipData(ClipData.newRawUri("촬영한 포장", uri));
        return result.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }
}
