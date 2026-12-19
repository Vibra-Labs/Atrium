/** What a visitor reads when the instance takes no new accounts: the workspace's name on its own site. */
export function signupsClosedMessage(orgName: string | null | undefined): string {
  const who: string = orgName ? `${orgName} isn't` : "This Atrium instance isn't";
  return `${who} accepting new signups. If you already have an account, you can sign in.`;
}
