"use client";

import { useEffect, useId, useRef } from "react";

export function LaunchLogoMotion({ onComplete }: { onComplete: () => void }) {
  const id = useId();
  const light = useRef<SVGRectElement>(null);

  useEffect(() => {
    // The first paint can precede hydration. Observe that same sweep, even
    // when it has already finished, without starting a second one-second wait.
    const motion = light.current?.getAnimations?.()[0];
    if (!motion) {
      const timer = window.setTimeout(onComplete, 1000);
      return () => window.clearTimeout(timer);
    }

    const controller = new AbortController();
    const { signal } = controller;
    const complete = () => {
      if (!signal.aborted) onComplete();
    };
    const syncVisibility = () => {
      if (motion.playState === "finished") return;
      if (document.hidden) motion.pause();
      else if (motion.playState === "paused") motion.play();
    };
    document.addEventListener("visibilitychange", syncVisibility, { signal });
    syncVisibility();
    void motion.finished.then(complete, complete);
    return () => controller.abort();
  }, [onComplete]);

  return (
    <svg className="launch-motion" viewBox="0 580 900 440" aria-hidden="true">
      <defs>
        <filter id={`${id}-paper`} colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            {(["feFuncR", "feFuncG", "feFuncB"] as const).map(Channel => (
              <Channel key={Channel} type="table" tableValues="0 .05 .10 .15 .20 .25 .30 .35 .40 .45 .50 .55 .60 .65 .70 .75 .80 .85 .90 1 1" />
            ))}
          </feComponentTransfer>
        </filter>
        <linearGradient id={`${id}-light`} gradientUnits="userSpaceOnUse" x1="-139" y1="764" x2="139" y2="836">
          <stop stopColor="#1049b6" />
          <stop offset=".24" stopColor="#1653c2" />
          <stop offset=".46" stopColor="#357ae1" />
          <stop offset=".55" stopColor="#4589eb" />
          <stop offset=".8" stopColor="#1656c5" />
          <stop offset="1" stopColor="#1049b6" />
        </linearGradient>
        {/* Paint the B1 letterforms separately. Combining their clip paths fills the counter in ㅍ. */}
        {/* Keep mask edges outside the paint to avoid hairlines at fractional pixel sizes. */}
        <mask id={`${id}-name`} maskUnits="userSpaceOnUse" x="0" y="675" width="900" height="250">
          <g fill="white" transform="translate(450 800) skewX(-8) scale(0.1155335295028651)">
            <path transform="translate(-3277.5 330)" d="M913,-324L913,-185 49,-185 49,-324 396,-324 396,-379C301.3,-386.3 226.5,-406 171.5,-438 116.5,-470 89,-514 89,-570 89,-634 124.8,-682.3 196.5,-715 268.2,-747.7 363,-764 481,-764 599,-764 693.8,-747.7 765.5,-715 837.2,-682.3 873,-634 873,-570 873,-514 845.5,-470 790.5,-438 735.5,-406 660.7,-386.3 566,-379L566,-324z M269,-570C269,-549.3 288,-533.5 326,-522.5 364,-511.5 415.7,-506 481,-506 546.3,-506 598,-511.5 636,-522.5 674,-533.5 693,-549.3 693,-570 693,-590 673.8,-605.7 635.5,-617 597.2,-628.3 545.7,-634 481,-634 416.3,-634 364.8,-628.3 326.5,-617 288.2,-605.7 269,-590 269,-570z M271,-37L873,-37 873,104 99,104 99,-147 271,-147z" />
            <path transform="translate(-2332.5 310.5)" d="M868,-331L99,-331 99,-745 272,-745 272,-487 868,-487z M913,-101L568,-101 568,124 394,124 394,-101 49,-101 49,-258 913,-258z" />
            <path transform="translate(-1423.5 323)" d="M875,104L706,104 706,-750 875,-750z M582,-260L255,-260 255,-88 440,-88C480,-88 520.3,-91.8 561,-99.5 601.7,-107.2 635,-117 661,-129L661,23C635.7,35.7 602.2,45.7 560.5,53 518.8,60.3 476.3,64 433,64L87,64 87,-410 414,-410 414,-578 85,-578 85,-730 582,-730z" />
            <path transform="translate(-516.5 317)" d="M456,-502C409.3,-476 354,-455.8 290,-441.5 226,-427.2 158.7,-419.3 88,-418L88,-549C150,-550.3 208.7,-557.3 264,-570 319.3,-582.7 360,-599.7 386,-621L98,-621 98,-750 864,-750 864,-621 573,-621C570.3,-614.3,568,-609.3,566,-606L886,-540 848,-414z M913,-382L913,-252 49,-252 49,-382 397,-382 397,-455 565,-455 565,-382z M481,-222C603.7,-222 699.7,-208.5 769,-181.5 838.3,-154.5 873,-111.7 873,-53 873,5.7 838.3,48.5 769,75.5 699.7,102.5 603.7,116 481,116 358.3,116 262.3,102.5 193,75.5 123.7,48.5 89,5.7 89,-53 89,-111.7 123.7,-154.5 193,-181.5 262.3,-208.5 358.3,-222 481,-222z M481,-10C622.3,-10 693,-24.3 693,-53 693,-67.7 674,-78.5 636,-85.5 598,-92.5 546.3,-96 481,-96 415.7,-96 364,-92.5 326,-85.5 288,-78.5 269,-67.7 269,-53 269,-24.3 339.7,-10 481,-10z" />
            <path transform="translate(436.5 330.5)" d="M625,-578L41,-578 41,-700 247,-700 247,-765 419,-765 419,-700 625,-700z M951,-447L851,-447 851,-267 682,-267 682,-750 851,-750 851,-605 951,-605z M333,-253C259,-253 197.2,-266.3 147.5,-293 97.8,-319.7 73,-357 73,-405 73,-453 97.8,-490.3 147.5,-517 197.2,-543.7 259,-557 333,-557 407,-557 468.7,-543.7 518,-517 567.3,-490.3 592,-453 592,-405 592,-357 567.3,-319.7 518,-293 468.7,-266.3 407,-253 333,-253z M333,-442C301.7,-442 277,-438.8 259,-432.5 241,-426.2 232,-417 232,-405 232,-393 241,-383.8 259,-377.5 277,-371.2 301.7,-368 333,-368 364.3,-368 389,-371.2 407,-377.5 425,-383.8 434,-393 434,-405 434,-417 425,-426.2 407,-432.5 389,-438.8 364.3,-442 333,-442z M687,-237L851,-237 851,104 97,104 97,-237 261,-237 261,-189 687,-189z M687,-22L687,-70 261,-70 261,-22z" />
            <path transform="translate(1408.5 318)" d="M875,-750L875,-242 706,-242 706,-750z M358,-420C320.7,-371.3 276.3,-332.2 225,-302.5 173.7,-272.8 118.7,-256.7 60,-254L60,-409C104.7,-414.3 144.5,-432.2 179.5,-462.5 214.5,-492.8 242,-532.7 262,-582 282,-631.3 292.3,-686 293,-746L463,-736C463,-672,451.7,-609.7,429,-549L670,-387 576,-268z M107,-212L875,-212 875,114 703,114 703,-67 107,-67z" />
            <path transform="translate(2315.5 323)" d="M869,-407L93,-407 93,-534 224,-534 224,-623 102,-623 102,-750 860,-750 860,-623 738,-623 738,-534 869,-534z M392,-534L570,-534 570,-623 392,-623z M565,-240L565,-195 863,-195 863,104 99,104 99,-195 397,-195 397,-240 49,-240 49,-368 913,-368 913,-240z M696,-71L266,-71 266,-20 696,-20z" />
          </g>
        </mask>
      </defs>
      <image href="/icons/onway-motion-v1.1-512.png" x="258.64" y="537.64" width="382.72" height="382.72" filter={`url(#${id}-paper)`} />
      <g transform="translate(0 91)" mask={`url(#${id}-name)`}>
        <rect x="45" y="720" width="810" height="160" fill="#1049b6" />
        <rect ref={light} className="launch-sweep" x="-180" y="720" width="360" height="160" fill={`url(#${id}-light)`} />
      </g>
    </svg>
  );
}
