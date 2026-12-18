/** Genera una clave nueva para el secreto STATE_KEY (32 bytes en base64). Uso: npm run state-key */
import { newStateKey } from '../src/adapters/state/crypto';

console.log(newStateKey());
