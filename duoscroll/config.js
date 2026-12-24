// Duoscroll config. Everything here is safe to be public.
// Live sync goes through Supabase Realtime (broadcast + presence only, no tables).
// The publishable key below belongs to the "Hook central" Supabase project.
export const CONFIG = {
  supabaseUrl: 'https://czagxjrldmngplbxitas.supabase.co',
  supabaseKey: 'sb_publishable_s4sf0ue3Qr-E3EUZI7elKw_xajR1H7a',
  // Optional: a TURN server for voice when phones are on strict mobile networks.
  // Example: [{ urls: 'turn:your.turn.host:3478', username: 'u', credential: 'p' }]
  turnServers: [],
};
