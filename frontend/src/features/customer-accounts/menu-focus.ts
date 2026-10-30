/**
 * Open a dialog from a menu item so that closing the dialog gives focus back to the button that opened the menu.
 *
 * A dialog opened in the same tick as a menu item is chosen starts while the menu is still closing, with nothing focused,
 * so the dialog has nothing to return to. The button is found from the menu (the menu is labelled by its trigger), put
 * back in focus once the menu has gone, and only then is the dialog opened: the dialog remembers the focused element
 * when it opens and restores it when it closes.
 */
export function openFromMenu(open: () => void): void {
  const menu = document.activeElement?.closest('[role="menu"]');
  const triggerId = menu?.getAttribute("aria-labelledby");
  const opener = triggerId ? document.getElementById(triggerId) : null;
  window.setTimeout(() => {
    if (opener?.isConnected) opener.focus();
    open();
  }, 0);
}
