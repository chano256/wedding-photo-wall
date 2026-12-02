import { describe, expect, it, vi } from 'vitest';
import { attachDialogLightDismiss, isPointerOutsideRect, type DialogLike } from '../src/lib/dialog';

function createFakeDialog(rect = { left: 100, right: 300, top: 100, bottom: 300 }) {
  const listeners: Record<string, Set<(e: { clientX: number; clientY: number }) => void>> = {
    pointerdown: new Set(),
    pointerup: new Set(),
  };
  const close = vi.fn();

  const dialog: DialogLike = {
    getBoundingClientRect: () => rect,
    close,
    addEventListener: (type, fn) => {
      listeners[type]?.add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners[type]?.delete(fn);
    },
  };

  const emit = (type: 'pointerdown' | 'pointerup', clientX: number, clientY: number) => {
    for (const fn of listeners[type]!) fn({ clientX, clientY });
  };

  return { dialog, close, emit, listeners };
}

describe('isPointerOutsideRect', () => {
  const rect = { left: 10, right: 110, top: 20, bottom: 120 };

  it('returns false inside or on edges of the rect', () => {
    expect(isPointerOutsideRect(50, 50, rect)).toBe(false);
    expect(isPointerOutsideRect(10, 20, rect)).toBe(false);
    expect(isPointerOutsideRect(110, 120, rect)).toBe(false);
  });

  it('returns true outside any edge of the rect', () => {
    expect(isPointerOutsideRect(9, 50, rect)).toBe(true);
    expect(isPointerOutsideRect(111, 50, rect)).toBe(true);
    expect(isPointerOutsideRect(50, 19, rect)).toBe(true);
    expect(isPointerOutsideRect(50, 121, rect)).toBe(true);
  });
});

describe('attachDialogLightDismiss', () => {
  it('closes when both pointerdown and pointerup occur outside the dialog rect', () => {
    const { dialog, close, emit } = createFakeDialog();
    attachDialogLightDismiss(dialog);

    emit('pointerdown', 20, 20);
    emit('pointerup', 25, 25);

    expect(close).toHaveBeenCalledTimes(1);
  });

  it('does not close when clicking inside the dialog', () => {
    const { dialog, close, emit } = createFakeDialog();
    attachDialogLightDismiss(dialog);

    emit('pointerdown', 150, 150);
    emit('pointerup', 150, 150);

    expect(close).not.toHaveBeenCalled();
  });

  it('does not close when dragging from inside the dialog out onto the backdrop', () => {
    const { dialog, close, emit } = createFakeDialog();
    attachDialogLightDismiss(dialog);

    emit('pointerdown', 150, 150);
    emit('pointerup', 20, 20);

    expect(close).not.toHaveBeenCalled();
  });

  it('does not close when pressing outside and releasing inside', () => {
    const { dialog, close, emit } = createFakeDialog();
    attachDialogLightDismiss(dialog);

    emit('pointerdown', 20, 20);
    emit('pointerup', 150, 150);

    expect(close).not.toHaveBeenCalled();
  });

  it('detaches listeners when cleanup is called', () => {
    const { dialog, close, emit, listeners } = createFakeDialog();
    const detach = attachDialogLightDismiss(dialog);

    expect(listeners.pointerdown!.size).toBe(1);
    expect(listeners.pointerup!.size).toBe(1);

    detach();

    expect(listeners.pointerdown!.size).toBe(0);
    expect(listeners.pointerup!.size).toBe(0);

    emit('pointerdown', 20, 20);
    emit('pointerup', 20, 20);
    expect(close).not.toHaveBeenCalled();
  });
});
