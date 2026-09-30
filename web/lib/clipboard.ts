/** Copy from a user action, including local-network HTTP previews. */
export async function writeClipboardText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  // The async Clipboard API is unavailable on HTTP LAN origins. The browser's
  // user-gesture copy command still supports copying without a secure context.
  const active = document.activeElement;
  const selection = document.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) =>
        selection.getRangeAt(index).cloneRange(),
      )
    : [];
  const field = document.createElement('textarea');
  field.value = value;
  field.readOnly = true;
  field.tabIndex = -1;
  field.setAttribute('aria-hidden', 'true');
  Object.assign(field.style, {
    position: 'fixed',
    opacity: '0',
    left: '0',
    top: '0',
    pointerEvents: 'none',
  });
  // Keep temporary focus inside any active dialog's focus trap.
  const container =
    active?.closest('[role="dialog"], [role="alertdialog"]') ?? document.body;
  container.appendChild(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, value.length);
    // eslint-disable-next-line typescript/no-deprecated -- HTTP origins have no async Clipboard API.
    if (!document.execCommand('copy')) throw new Error('Clipboard copy failed');
  } finally {
    field.remove();
    if (active instanceof HTMLElement && active.isConnected)
      active.focus({ preventScroll: true });
    selection?.removeAllRanges();
    for (const range of ranges) selection?.addRange(range);
  }
}
