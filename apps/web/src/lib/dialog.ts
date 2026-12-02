export interface DialogRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface DialogLike {
  getBoundingClientRect(): DialogRect;
  close(): void;
  addEventListener(type: 'pointerdown' | 'pointerup', listener: (event: { clientX: number; clientY: number }) => void): void;
  removeEventListener(type: 'pointerdown' | 'pointerup', listener: (event: { clientX: number; clientY: number }) => void): void;
}

/**
 * Checks whether a pointer coordinate lies outside a dialog's bounding box.
 * Testing coordinates (instead of event.target) prevents accidental dismissal on
 * padding clicks or gaps between child elements.
 */
export function isPointerOutsideRect(clientX: number, clientY: number, rect: DialogRect): boolean {
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
}

/**
 * Fallback light-dismiss handler for modal `<dialog closedby="any">` in browsers
 * without native `closedBy` support (e.g. Safari). Requires both pointerdown and
 * pointerup outside the dialog box so text-selection drags onto the backdrop do
 * not close the dialog.
 */
export function attachDialogLightDismiss(dialog: DialogLike): () => void {
  if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) {
    return () => {};
  }

  let pressedOutside = false;

  const onPointerDown = (event: { clientX: number; clientY: number }) => {
    pressedOutside = isPointerOutsideRect(event.clientX, event.clientY, dialog.getBoundingClientRect());
  };

  const onPointerUp = (event: { clientX: number; clientY: number }) => {
    const releasedOutside = isPointerOutsideRect(event.clientX, event.clientY, dialog.getBoundingClientRect());
    if (pressedOutside && releasedOutside) {
      dialog.close();
    }
    pressedOutside = false;
  };

  dialog.addEventListener('pointerdown', onPointerDown);
  dialog.addEventListener('pointerup', onPointerUp);

  return () => {
    dialog.removeEventListener('pointerdown', onPointerDown);
    dialog.removeEventListener('pointerup', onPointerUp);
  };
}
