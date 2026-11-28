/**
 * Minimal ambient types for clipper-lib (untyped upstream). Only the surface
 * this project actually calls is declared; everything else is `any`.
 */
declare module 'clipper-lib' {
  export interface IntPoint {
    X: number;
    Y: number;
  }
  export type Path = IntPoint[];
  export type Paths = Path[];

  export class PolyNode {
    Childs(): PolyNode[];
    Contour(): Path;
    IsHole(): boolean;
    Parent(): PolyNode | null;
  }
  export class PolyTree extends PolyNode {
    Total(): number;
    GetFirst(): PolyNode | null;
  }

  export class ClipperBase {
    AddPath(path: Path, polyType: number, closed: boolean): boolean;
    AddPaths(paths: Paths, polyType: number, closed: boolean): boolean;
  }
  export class Clipper extends ClipperBase {
    constructor(initOptions?: number);
    Execute(clipType: number, solution: Paths, subjFill: number, clipFill: number): boolean;
    Execute(clipType: number, solution: PolyTree, subjFill: number, clipFill: number): boolean;
    static Area(path: Path): number;
    ReverseSolution: boolean;
    StrictlySimple: boolean;
    PreserveCollinear: boolean;
  }
  export class ClipperOffset {
    constructor(miterLimit?: number, arcTolerance?: number);
    AddPath(path: Path, joinType: number, endType: number): void;
    AddPaths(paths: Paths, joinType: number, endType: number): void;
    Execute(solution: Paths, delta: number): void;
    Execute(solution: PolyTree, delta: number): void;
  }

  const _default: {
    Clipper: typeof Clipper;
    ClipperBase: typeof ClipperBase;
    ClipperOffset: typeof ClipperOffset;
    PolyTree: typeof PolyTree;
    PolyNode: typeof PolyNode;
    Paths: new () => Paths;
    Path: new () => Path;
    ClipType: { ctIntersection: number; ctUnion: number; ctDifference: number; ctXor: number };
    PolyType: { ptSubject: number; ptClip: number };
    PolyFillType: { pftEvenOdd: number; pftNonZero: number; pftPositive: number; pftNegative: number };
    JoinType: { jtSquare: number; jtRound: number; jtMiter: number };
    EndType: { etOpenSquare: number; etOpenRound: number; etOpenButt: number; etClosedLine: number; etClosedPolygon: number };
    JS: {
      Lighten(path: Path, tolerance: number): Path;
      Clean(path: Path, distance: number): Path;
    };
    IntPoint: { op_Equality(a: IntPoint, b: IntPoint): boolean };
  };
  export default _default;
}
