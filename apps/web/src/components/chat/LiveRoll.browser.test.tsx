import "~/index.css";

import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { LiveRoll, useLiveRoll } from "./LiveRoll";

function Slab({ face }: { face: string }) {
  const roll = useLiveRoll(face, face, false);
  return <LiveRoll state={roll} renderFace={(label) => <span>{label}</span>} />;
}

// A slab that turns within 500ms of mounting settles at once, as after switching threads.
async function mountRested() {
  const screen = await render(<Slab face="read" />, { router: false });
  vi.advanceTimersByTime(550);
  const wrapper = screen.container.querySelector<HTMLElement>(".live-roll")!;
  const slab = wrapper.querySelector<HTMLElement>(".live-roll-slab")!;
  return { screen, wrapper, slab, faces: () => slab.querySelectorAll(".live-roll-face").length };
}

describe("LiveRoll", () => {
  it("turns from the face it rested on when two tools change before one frame", async () => {
    using _timers = fakeTimers();
    const { screen, slab } = await mountRested();
    await using _screen = screen;

    await screen.rerender(<Slab face="edit" />);
    await screen.rerender(<Slab face="test" />);
    vi.advanceTimersToNextFrame();

    const turn = slab.getAnimations().find((animation) => animation instanceof CSSTransition);
    if (!(turn?.effect instanceof KeyframeEffect)) throw new Error("The slab did not turn.");
    const [from, to] = turn.effect
      .getKeyframes()
      .map((frame) => new DOMMatrix(String(frame.transform)));
    // m22 is the cosine of the slab's rotateX: 0 quarter turns, then 2.
    expect(from!.m22).toBeCloseTo(1);
    expect(to!.m22).toBeCloseTo(-1);
  });

  it("ignores a transitionend from the previous turn while the next waits for its frame", async () => {
    using _timers = fakeTimers();
    const { screen, wrapper, slab, faces } = await mountRested();
    await using _screen = screen;

    await screen.rerender(<Slab face="edit" />);
    vi.advanceTimersToNextFrame();
    await screen.rerender(<Slab face="test" />);
    await act(() =>
      slab.dispatchEvent(
        new TransitionEvent("transitionend", { propertyName: "transform", bubbles: true }),
      ),
    );

    expect(faces()).toBe(3);
    vi.advanceTimersToNextFrame();
    expect(wrapper.style.getPropertyValue("--live-roll-step")).toBe("2");
  });

  it("settles a turn still waiting for its frame when the tab hides", async () => {
    using _timers = fakeTimers();
    const { screen, wrapper, faces } = await mountRested();
    await using _screen = screen;

    await screen.rerender(<Slab face="edit" />);
    using _hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(() => document.dispatchEvent(new Event("visibilitychange")));

    expect(faces()).toBe(1);
    expect(wrapper.dataset.rolling).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
