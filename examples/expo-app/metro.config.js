const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The SDK is linked from this monorepo (file:../../packages/client), so Metro
// has to watch the repo root and resolve react-native from this app.
// Apps that install @rn-debug-kit/client from npm need none of this.
config.watchFolders = [path.resolve(__dirname, '../..')];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];

module.exports = config;
