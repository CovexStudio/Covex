import { NIGHT_REVEAL_ADDRESS, NIGHT_REVEAL_TX } from './nightReveal.js';

export const PUBLIC_LOCK_TX = 'db9dfe76b4270411f47bb03d7da2107f5890b6cb4c9fa92a4b2ec9970fe75ba6';
export const PUBLIC_LOCK_ADDRESS = 'kaspa:pqzyns2j9j7cgfh82ysd7sgvvupw8na68nfnguyyxfjt2qxr6nkq6jtv2hyyf';
export const TWO_PATHS_TX = '100b20f93b35900a1acd37c331f78d1fd015b404c4d67671b046bf98922794be';
export const TWO_PATHS_ADDRESS = 'kaspa:pr82mc7c7ja5c8r30x63atyjqmyxcpk7wyy7k7gwrynxd7a79e8n7rfpfntjf';

// Owner rule t55u: ids and addresses only. No house page names, hooks or pictures.
export const OUTCOME_STANDING = Object.freeze([
  {
    id: 'standing-public-lock',
    tx: PUBLIC_LOCK_TX,
    address: PUBLIC_LOCK_ADDRESS,
  },
  {
    id: 'standing-night-reveal',
    tx: NIGHT_REVEAL_TX,
    address: NIGHT_REVEAL_ADDRESS,
  },
  {
    id: 'standing-two-paths',
    tx: TWO_PATHS_TX,
    address: TWO_PATHS_ADDRESS,
  },
]);
