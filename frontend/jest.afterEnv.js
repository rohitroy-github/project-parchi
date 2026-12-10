/* global beforeEach */
// The app saves the conversation on the phone (AsyncStorage). Start every test
// with an empty store, so one test's chat never shows up in the next.
const AsyncStorage = require('@react-native-async-storage/async-storage');

beforeEach(() => (AsyncStorage.default ?? AsyncStorage).clear());
