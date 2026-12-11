# Liquid Orb composer renderer

The shader and its parameter packing are adapted from [LerSent001/orb](https://github.com/LerSent001/orb/tree/8d1736e1fc5b41a5037b524403f35b7952b038f0) under the included MIT license. The preset uses the shared chrome / Liquid Glass Thinking settings. OMH recolors the shader neon purple and renders it beside assistant replies only before the first response chunk. The most recent assistant reply continues with a CSS shimmer after the first chunk. The composer uses a separate black-chrome CSS orb with moving reflections and a still reduced-motion version. It makes no requests for camera or microphone permission and does not send prompts, transcripts or provider keys to the orb or to the editor.

The editor, audio inputs, rendering UI and Toolcraft code are not imported. The public preview uses the shader on capable browsers, with a CSS fallback on unsupported browsers and a static orb when reduced motion is enabled.
