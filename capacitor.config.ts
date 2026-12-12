import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'in.billsafe.app',
  appName: 'BillSafe',
  webDir: 'dist',
  android: {
    backgroundColor: '#F6F5F0',
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
    hostname: 'localhost',
  },
};

export default config;
