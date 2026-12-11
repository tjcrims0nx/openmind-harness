// The shared Liquid Glass chrome preset, recolored for OMH assistant replies.
import {stylePresets,type OrbParams} from './presets';

export const chromeThinking: OrbParams = {
 ...stylePresets.chrome,
 style:'chrome', glassEnabled:true, speed:1.4, radius:.72, contourDeform:0, zoom:.36, warp:3.8,
 ridgeAmt:.44, sharp:5.2, bandDensity:2, metalDepth:.25, metalRoughness:.22, chromaticShift:.42,
 metalScale:.77, metalStretch:.23, metalAngle:65, metalOffset:0, metalPhase:0, metalEvolution:1,
 particleDensity:.72, ribbonCount:5, ribbonWidth:.42, ribbonTwist:1.25, ribbonFold:.55,
 ribbonBreath:.3, particleSize:1.2, particleBloom:.7, shade:.58, exposure:1.08,
 sheen:.36, gloss:.28, glassOpacity:.42, shellMidAlpha:.2, shellEdgeAlpha:.22,
 edgeSoftness:.005, edgeGlow:0, colorA:'#F4CBFF', colorB:'#BF4CFF', colorC:'#491087',
 colorD:'#070013', highlightColor:'#F4CBFF', shellInner:'#F4CBFF', shellMid:'#BF4CFF',
 shellEdge:'#F4CBFF', sheenColor:'#F6DCFF', specColor:'#EDB7FF', canvasColor:'#10031E',
 glowColor:'#F4CBFF',
};
