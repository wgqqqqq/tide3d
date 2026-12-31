// Conservative road-aligned envelopes include mirrors and the maximum visible yaw.
const coupeBounds = { halfWidth: 1.37, halfLength: 2.48 };
const sedan = { halfWidth: 1.28, halfLength: 2.39 };
const freight = { halfWidth: 1.46, halfLength: 2.62 };
export const dimensions = { coupe: coupeBounds, sedan, truck: freight };
