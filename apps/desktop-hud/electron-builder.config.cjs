module.exports = {
  appId: 'com.gemetron.desktop',
  productName: 'IGRIS',
  electronVersion: '45.7.0',
  electronDist: '../../node_modules/electron/dist',
  asar: true,
  npmRebuild: false,
  directories: { output: '../../release/desktop' },
  files: ['dist/**/*', 'package.json', '!**/*.map'],
  // koffi carries a native N-API binding; it must live outside the asar
  // archive so Windows can load it at runtime.
  asarUnpack: ['**/node_modules/koffi/**', '**/node_modules/@koromix/**', 'dist/native-glass/**', 'dist/voice-vad/**', 'dist/semantic-native/**'],
  extraResources: [
    {
      from: '../../temp/package-native',
      to: 'scripts',
      filter: ['Win32Input.exe', 'Win32Input.dll', 'Win32Pin.dll'],
    },
    { from: '../../scripts', to: 'scripts', filter: ['ocr-screen.ps1', 'wake-word.ps1'] },
    { from: '../../assets/icons', to: 'assets/icons', filter: ['jarvis.ico'] },
  ],
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: '../../assets/icons/jarvis.ico',
    artifactName: 'IGRIS-Setup-${version}-${arch}.${ext}',
    // Authenticode signing is controlled by environment variables.
    // electron-builder reads CSC_LINK and CSC_KEY_PASSWORD automatically.
    // Never hard-code certificate passwords in this file.
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    runAfterFinish: false,
    deleteAppDataOnUninstall: false,
  },
  protocols: [{ name: 'IGRIS summon', schemes: ['gemetron', 'gematron'] }],
  publish: [{ provider: 'github', owner: 'tnkavin1-prog', repo: 'IGRIS', releaseType: 'release' }],
};
