/** Shared fail-closed media policy for Electron's two permission hooks. */
export interface HudPermissionDetails {
  isMainFrame?: boolean;
  mediaType?: string;
  mediaTypes?: string[];
}
export function allowHudPermission(
  trustedContents: boolean,
  expectedUrl: string,
  requestingUrl: string,
  permission: string,
  details: HudPermissionDetails,
): boolean {
  if (
    !trustedContents ||
    details.isMainFrame !== true ||
    !expectedUrl.startsWith('file:') ||
    requestingUrl !== expectedUrl
  )
    return false;
  if (permission === 'notifications') return true;
  if (permission === 'media') {
    if (Array.isArray(details.mediaTypes))
      return details.mediaTypes.length > 0 && details.mediaTypes.every((type) => type === 'audio');
    return details.mediaType === 'audio';
  }
  return permission === 'microphone' || permission === 'audioCapture';
}
