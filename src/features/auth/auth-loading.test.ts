import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AuthLoadingScreen, InitialLaunch, LaunchTimingProvider } from "./auth-loading";

describe("privacy-safe application entry", () => {
  it("starts with one flat logo and wordmark even while session checks are pending", () => {
    const markup = renderToStaticMarkup(createElement(InitialLaunch, null,
      createElement(AuthLoadingScreen, { stage: "session" })));
    expect(markup.match(/<image\b/g)).toHaveLength(1);
    expect(markup).toContain('/icons/onway-motion-v1.1-512.png');
    expect(markup.match(/class="launch-sweep"/g)).toHaveLength(1);
    expect(markup.match(/<path\b/g)).toHaveLength(7);
    expect(markup).not.toMatch(/<video\b|\.mp4|\bposter=/);
    expect(markup).toContain('<p role="status" class="sr-only">급식길을 열고 있어요</p>');
    expect(markup).not.toMatch(/auth-launch-content|data-loading-indicator/);
  });

  it.each(["boot", "session", "workspace"] as const)("shows the company name and one status without a second logo during %s", (stage) => {
    const markup = renderToStaticMarkup(createElement(LaunchTimingProvider, null,
      createElement(AuthLoadingScreen, { stage })));
    expect(markup).toContain('class="auth-launch-brand"');
    expect(markup).not.toMatch(/<img\b|<image\b|<video\b/);
    const heading = markup.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1];
    expect(heading?.replace(/<wbr\s*\/?>/g, "")).toBe("온누리종합식품");
    expect(markup).not.toContain("급식길");
    expect(markup).not.toContain("/icons/");
    expect(markup.match(/role="status"/g)).toHaveLength(1);
    expect(markup).toContain(`data-auth-stage="${stage}"`);
    expect(markup).not.toContain("workspace-navigation");
    expect(markup).not.toContain("data-loader-piece");
    expect(markup).not.toContain("aria-valuenow");
  });

  it("preserves recovery instructions instead of replacing them with a generic loading message", () => {
    const message = "로그인은 유지되어 있어요. 연결이 돌아오면 자동으로 이어집니다.";
    const markup = renderToStaticMarkup(createElement(AuthLoadingScreen, { stage: "session", message, waitingForConnection: true }));
    expect(markup).toContain(message);
    expect(markup.split(message)).toHaveLength(2);
    expect(markup).not.toContain("로그인 상태를 확인하고 있습니다.");
    expect(markup.match(/role="status"/g)).toHaveLength(1);
    expect(markup).toContain('data-auth-stage="connection"');
    expect(markup).not.toContain("data-loading-indicator");
  });
});
