import { describe, expect, it } from 'vitest';
import { computePopoverLayout } from './usePopoverLayout';

describe('computePopoverLayout', () => {
  it('shrinks and clamps the model menu inside a narrow side chat pane without left clipping', () => {
    // 320px wide right sidebar side chat (x = 960..1280), with 8px margin -> bounds 968..1272 (304px).
    const { style, placement } = computePopoverLayout({
      anchor: { left: 1120, right: 1210, top: 640, bottom: 668 },
      bounds: { left: 968, right: 1272, top: 48, bottom: 712 },
      preferredWidth: 380,
      minWidth: 200,
      preferredHeight: 360,
      align: 'right',
      gap: 8,
    });

    expect(placement).toBe('above');
    expect(style.width).toBe(304);
    expect(style.right).toBe('auto');
    // Absolute viewport left = anchor.left + style.left = 1120 + (-152) = 968 (exact left bound).
    expect(1120 + Number(style.left)).toBe(968);
    expect(1120 + Number(style.left) + Number(style.width)).toBe(1272);
  });

  it('keeps preferred width right-aligned to the pill in a wide main chat pane', () => {
    const { style, placement } = computePopoverLayout({
      anchor: { left: 740, right: 860, top: 640, bottom: 668 },
      bounds: { left: 268, right: 1052, top: 48, bottom: 712 },
      preferredWidth: 380,
      align: 'right',
      gap: 8,
    });

    expect(placement).toBe('above');
    expect(style.width).toBe(380);
    // Viewport left = 860 - 380 = 480 -> relative left = 480 - 740 = -260.
    expect(style.left).toBe(-260);
    expect(740 + Number(style.left) + Number(style.width)).toBe(860);
  });

  it('clamps the 584px agent+model picker inside a narrowed main chat pane so container queries engage', () => {
    const { style } = computePopoverLayout({
      anchor: { left: 540, right: 660, top: 640, bottom: 668 },
      bounds: { left: 268, right: 732, top: 48, bottom: 712 }, // 464px wide
      preferredWidth: 584,
      minWidth: 220,
      preferredHeight: 352,
      align: 'right',
    });

    expect(style.width).toBe(464);
    expect(540 + Number(style.left)).toBe(268);
    expect(540 + Number(style.left) + Number(style.width)).toBe(732);
  });

  it('flips below the trigger when space above is too tight and space below is larger', () => {
    const { style, placement } = computePopoverLayout({
      anchor: { left: 400, right: 500, top: 120, bottom: 148 },
      bounds: { left: 200, right: 900, top: 40, bottom: 700 },
      preferredWidth: 380,
      preferredHeight: 360,
      align: 'right',
      gap: 8,
    });

    expect(placement).toBe('below');
    expect(style.top).toBe('calc(100% + 8px)');
    expect(style.bottom).toBe('auto');
    expect(Number(style.maxHeight)).toBeGreaterThanOrEqual(500);
  });
});
