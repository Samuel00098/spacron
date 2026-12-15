// Expo patches FormData on import, so initialize React Native globals first.
import 'react-native/Libraries/Core/InitializeCore';
import { registerRootComponent } from 'expo';
import App from './App';

registerRootComponent(App);
