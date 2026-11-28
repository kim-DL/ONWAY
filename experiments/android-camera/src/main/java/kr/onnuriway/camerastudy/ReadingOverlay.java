package kr.onnuriway.camerastudy;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.PointF;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.view.View;

/** Corners surround the actual detected line or code. The middle stays clear for small print. */
public final class ReadingOverlay extends View {
    private static final int[] DIRECTIONS = {1, -1};
    private final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
    private RectF bounds;
    private PointF meter;
    private boolean confirmed;

    public ReadingOverlay(Context context, AttributeSet attrs) {
        super(context, attrs);
        ink.setStyle(Paint.Style.STROKE);
        ink.setStrokeWidth(2 * getResources().getDisplayMetrics().density);
    }

    void show(RectF next, boolean stable) {
        bounds = next;
        confirmed = stable;
        invalidate();
    }

    void meter(PointF point) {
        meter = point;
        invalidate();
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (meter != null) {
            ink.setColor(0xFFEDCE75);
            canvas.drawCircle(meter.x, meter.y, 14 * getResources().getDisplayMetrics().density, ink);
        }
        if (bounds == null) return;
        ink.setColor(confirmed ? 0xFF64F4BE : 0xFFFAFAFA);
        float arm = Math.min(16 * getResources().getDisplayMetrics().density,
                Math.min(bounds.width(), bounds.height()) / 3);
        for (int dx : DIRECTIONS) {
            for (int dy : DIRECTIONS) {
                float x = dx == 1 ? bounds.left : bounds.right;
                float y = dy == 1 ? bounds.top : bounds.bottom;
                canvas.drawLine(x, y, x + dx * arm, y, ink);
                canvas.drawLine(x, y, x, y + dy * arm, ink);
            }
        }
    }
}
