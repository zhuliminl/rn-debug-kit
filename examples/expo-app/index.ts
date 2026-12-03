import { registerRootComponent } from 'expo';

import App from './App';

// The one line rn-debug-kit needs. Start the server with `npm run debugger` (or `npx rn-debug-kit`).
if (__DEV__) {
  require('@rn-debug-kit/client').connect({ appName: 'Expo example' });
}

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
registerRootComponent(App);
