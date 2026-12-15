// The two earlier draws. Each still holds the 2 KAS seed it was opened with.
// They stay on their own addresses. The 10,000 KAS draw does not spend them.

export const HELD_LOCKS = [
  {
    id: 'ten',
    path: '/raffle/ten',
    name: 'Ten ticket lock',
    address: 'kaspa:prvwh98mp5g4k4fud3uufqzshy9dyu5yt7q9lv02xf2tsxuxreuugr9zwxevr',
    seedTx: 'f9675d87419d72773981f9a9b37753890567a59a516c7bfe906322dc5059cd76',
    tickets: 10,
    ticketKas: 10,
    prizeKas: 98,
    feeKas: 2,
    seedKas: 2,
    refundAfter: 580000000,
    hook: 'Ten tickets, 10 KAS each. This covenant still holds the 2 KAS it was opened with.',
  },
  {
    id: 'thousand',
    path: '/raffle/thousand',
    name: '1,000 KAS ticket lock',
    address: 'kaspa:pz665emxfng328ln0h4y5zap3e7fvas8zxk9545dulzaur3xuval65n30nffg',
    seedTx: '0b22f4ca073064f175bfa0f1988cea6b323fae82e90b929d15c24997cb76ff8f',
    tickets: 10,
    ticketKas: 1000,
    prizeKas: 9800,
    feeKas: 200,
    seedKas: 2,
    refundAfter: 580000000,
    hook: 'Ten tickets, 1,000 KAS each. This covenant still holds the 2 KAS it was opened with.',
  },
];

export function heldLock(id) {
  return HELD_LOCKS.find((lock) => lock.id === id) || null;
}
