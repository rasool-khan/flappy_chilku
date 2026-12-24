// top %, width px, seconds to cross, starting point as a fraction of the crossing
const CLOUDS = [
  [6, 104, 95, 0.12],
  [17, 78, 120, 0.72],
  [30, 130, 80, 0.46],
  [44, 78, 140, 0.88],
  [12, 91, 105, 0.94],
] as const;

/** The game's sky and ground, stretched across the whole page. */
export default function World({ children }: { children: React.ReactNode }) {
  return (
    <main className="world">
      {CLOUDS.map(([top, width, seconds, start], i) => (
        <svg
          key={i}
          className="cloud"
          viewBox="0 0 8 4"
          width={width}
          shapeRendering="crispEdges"
          aria-hidden="true"
          style={{ top: `${top}%`, animationDuration: `${seconds}s`, animationDelay: `${-seconds * start}s` }}
        >
          <path d="M2 0h4v1h1v1h1v1H7v1H1V3H0V2h1V1h1z" />
        </svg>
      ))}
      <div className="world-ground" />
      {children}
    </main>
  );
}
