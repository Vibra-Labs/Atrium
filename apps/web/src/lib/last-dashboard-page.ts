// Remembers the last dashboard page outside settings, per tab and workspace, for "Back to app".

export const DASHBOARD_PATH = "/dashboard";
export const SETTINGS_PATH = "/dashboard/settings";
export const NOTIFICATIONS_PATH: string = `${SETTINGS_PATH}/notifications`;
export const SIDE_MENU_PATH: string = `${SETTINGS_PATH}/side-menu`;

export function isSettingsPath(pathname: string): boolean {
  return pathname === SETTINGS_PATH || pathname.startsWith(`${SETTINGS_PATH}/`);
}

/** Where "Back to app" goes: the remembered page if it is a dashboard page on this site, else the overview. */
export function backToAppHref(saved: string | null, origin: string): string {
  if (!saved?.startsWith("/")) return DASHBOARD_PATH;
  try {
    const url: URL = new URL(saved, origin);
    const isDashboard: boolean = url.pathname === DASHBOARD_PATH || url.pathname.startsWith(`${DASHBOARD_PATH}/`);
    if (url.origin !== origin || !isDashboard || isSettingsPath(url.pathname)) return DASHBOARD_PATH;
    return url.pathname + url.search;
  } catch (err) {
    console.error("Ignoring a bad saved page", err);
    return DASHBOARD_PATH;
  }
}

function storageKey(orgId: string): string {
  return `atrium:last-page:${orgId}`;
}

export function saveLastPage(orgId: string, path: string): void {
  try {
    sessionStorage.setItem(storageKey(orgId), path);
  } catch (err) {
    console.error("Could not remember the last page", err);
  }
}

export function loadBackHref(orgId: string): string {
  try {
    return backToAppHref(sessionStorage.getItem(storageKey(orgId)), window.location.origin);
  } catch (err) {
    console.error("Could not read the last page", err);
    return DASHBOARD_PATH;
  }
}
