import { BRAZIL, GLOBE_LAND } from './maps';

/** From Recife, on Brazil's eastern tip, over the ocean to the globe. */
const ROUTE = 'M184 100C250 5 380 5 444 80';
/** A plane seen from above, nose pointing along the x axis, centred on the route. */
const PLANE = 'M19 0c0-2-3-3-6-3H5L-4-18h-5l4 15h-8l-5-6h-3l2 9-2 9h3l5-6h8l-4 15h5L5 3h8c3 0 6-1 6-3z';

/** Brazil, a globe and a plane flying between them. Decoration only. */
export function FlightArt({ className }: { className: string }) {
  return (
    <svg className={`flight ${className}`} viewBox="0 0 588 224" aria-hidden="true" focusable="false">
      <path className="flight-map" d={BRAZIL} />
      <circle className="flight-dot" cx="184" cy="100" r="4" />
      <circle className="flight-map" cx="502" cy="138" r="78" />
      <path className="flight-land" d={GLOBE_LAND} />
      <path className="flight-route" d={ROUTE} />
      <g className="flight-moving">
        <path d={PLANE} />
        <animateMotion path={ROUTE} dur="3.2s" rotate="auto" repeatCount="indefinite" calcMode="spline" keyPoints="0;1" keyTimes="0;1" keySplines="0.4 0 0.6 1" />
        <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.9;1" dur="3.2s" repeatCount="indefinite" />
      </g>
      {/* Where the plane rests for people who ask for less motion. */}
      <g className="flight-still" transform="translate(314 26) rotate(-3)"><path d={PLANE} /></g>
    </svg>
  );
}
