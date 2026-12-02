import "./Skeleton.css";

export function Skeleton({ width, height, class: className = "" }: {
  width?: string | number;
  height?: string | number;
  class?: string;
}) {
  return <span class={`skeleton ${className}`} style={{ width, height }} aria-hidden="true" />;
}
