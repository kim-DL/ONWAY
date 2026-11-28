package kr.onnuriway.camerastudy;

import android.graphics.RectF;
import java.util.List;

/** All rectangles, taps and distances use the same preview pixels after CameraX's transform. */
final class PackageReading {
    record Mark(String text, RectF bounds, boolean barcode) {}

    static Mark nearest(List<Mark> marks, float x, float y, int width, int height) {
        float radius = Math.min(width, height) * .30f;
        RectF viewport = new RectF(0, 0, width, height);
        Mark closest = null;
        double closestEdge = Double.POSITIVE_INFINITY;
        double closestCentre = Double.POSITIVE_INFINITY;
        for (Mark mark : marks) {
            RectF b = mark.bounds();
            if (b.isEmpty() || !RectF.intersects(b, viewport)) continue;
            float dx = Math.max(0, Math.max(b.left - x, x - b.right));
            float dy = Math.max(0, Math.max(b.top - y, y - b.bottom));
            double fromBox = Math.hypot(dx, dy);
            if (fromBox > radius) continue;
            double fromCentre = Math.hypot(b.centerX() - x, b.centerY() - y);
            if (fromBox < closestEdge || (fromBox == closestEdge && fromCentre < closestCentre)) {
                closest = mark;
                closestEdge = fromBox;
                closestCentre = fromCentre;
            }
        }
        return closest;
    }

    private Mark previous;
    private long lastTime;
    private boolean stable;

    boolean observe(Mark mark, long now) {
        boolean same = previous != null && mark != null && mark.barcode() == previous.barcode()
                && mark.text().equals(previous.text()) && RectF.intersects(mark.bounds(), previous.bounds())
                && now - lastTime <= 1500 && now > lastTime;
        previous = mark;
        lastTime = now;
        stable = same;
        return stable;
    }

    boolean stable() { return stable; }
}
