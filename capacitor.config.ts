import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'in.billsafe.app',
  appName: 'BillSafe India',
  webDir: 'dist',
  android: {
    backgroundColor: '#F6F5F0',
    allowMixedContent: false,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
