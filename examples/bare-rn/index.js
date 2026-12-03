/**
 * @format
 */

import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

// The one line rn-debug-kit needs. Start the server with `npm run debugger` (or `npx rn-debug-kit`).
if (__DEV__) {
  require('@rn-debug-kit/client').connect({ appName: 'Bare RN example' });
}

AppRegistry.registerComponent(appName, () => App);
