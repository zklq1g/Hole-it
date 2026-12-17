export const CONFIG = {
  holeBaseScale: 0.78,       // generous starting rim for smooth early swallowing
  holeInnerRadius: 0.776,    // HoleGeo inner radius at scale 1
  holeOuterRadius: 0.997,    // HoleGeo rim outer radius at scale 1
  colliderScaleRatio: 0.915, // HoleCollider-Inner scale relative to visual
  holeWallRadiusRatio: 0.8,  // hole-vs-wall blocker radius / rim radius
  holeSpeedBase: 4.5,
  holeSpeedPerScale: 2.2,
  holeAccel: 18,
  gravity: -24,
  holeFriction: 0.32,
  itemFriction: 0.45,
  itemRestitution: 0.08,
  itemLinearDamping: 0.08,
  itemAngularDamping: 0.22,
  collectDepth: 0.85,        // item collected when y < -collectDepth * holeScale
  camFov: 45,
  camOffset: [0, 8.8, 9.4] as [number, number, number],
  camLookAhead: -1.6,
  camZoomPerLevel: 0.15,
  camFollow: 8,
  ambient: 0.5,
  sun: 0.55,
  shadowExtent: 12,
  shadowMapSize: 512,
  maxSubSteps: 3,
};
