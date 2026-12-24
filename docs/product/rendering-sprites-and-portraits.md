# Sprites and cached portraits

`@pocketrts/three` draws a battlefield's flat pictures (health bars, rings, names, particles, trails) from one texture atlas and makes unit pictures for the HUD offscreen. The two parts are independent. Both use the application's `three` peer and WebGL 2 renderer, and the game supplies every picture and decides what to show.

| Entry point | Exports |
|---|---|
| `@pocketrts/three/sprites`, `@pocketrts/three/sprites/core` | `SpriteAtlas`, `SpriteBatch` |
| `@pocketrts/three/sprites/kit` | `SpriteKit`, `SPRITE_LAYERS` |
| `@pocketrts/three/portraits`, `@pocketrts/three/portraits/core` | `PortraitRenderer`, `PortraitCache` |
| `@pocketrts/three/portraits/kit` | `PortraitKit`, `portraitCanvas` |

## Sprite atlas

`new SpriteAtlas({ createCanvas, size = 1024, maxSize = 4096, padding = 2 })` packs drawings into one canvas texture. `size` and `maxSize` are edge lengths in texels, `padding` the empty texels around each sprite. Keep `maxSize` within the renderer's largest texture size. `createCanvas(width, height)` makes the canvas, and is called again for each growth. A canvas of another size or without a 2D context is refused with an error.

- `add(width, height, scale, draw)` draws a sprite of `width` × `height` units at `scale` texels per unit and returns its `Sprite`. `draw(context)` works in those units from the sprite's top-left corner and is clipped to the sprite.
- `redraw(sprite, draw)` clears a sprite and draws it again at the same size and place.
- `texture` is the same object for the atlas's whole life. It holds premultiplied display values, with `flipY` off. `canvas`, `width` and `height` give the current picture.
- `dispose()` frees the GPU texture. Single sprites cannot be removed.

**Growth.** When a drawing does not fit, the atlas doubles its shorter edge, up to `maxSize` on both. Sprites keep their texel positions, so sprites already written for the current frame stay valid when a later `add` enlarges the atlas.

**No room.** `add` throws an `Error` when nothing fits within `maxSize`, or when the browser refuses a larger canvas. The atlas then stays as it was: same size, same sprites, usable for smaller drawings. A game whose number of pictures is open-ended, such as unit names, handles this error.

Sprite sizes and `scale` must be positive and finite, `size` a positive integer, `maxSize` an integer no smaller than `size` and `padding` a nonnegative integer. Violations throw `RangeError`.

## Sprite batches

`new SpriteBatch(texture, options?)` draws sprites from one texture in one instanced draw call. The texture stays the caller's and can be any premultiplied texture with `flipY` off. Add `mesh` to the scene and keep it at the world origin.

- `begin()` forgets the previous frame's sprites, `add(draw)` adds one and returns its index, `end()` uploads them. A batch without sprites is hidden. `count` and `capacity` report the current numbers.
- A full batch doubles its capacity and keeps the sprites already added.
- Sprites overlap in the order they were added. The batch does not sort them by depth.
- The mesh is never frustum culled and returns no raycast hits.
- Sprites are unaffected by lights, fog and tone mapping, and never write depth. They blend over the scene as they would on a 2D canvas.
- `dispose()` detaches the mesh and frees the batch's resources.

| Option | Default | Meaning |
|---|---|---|
| `depthTest` | true | Test against the scene's depth. |
| `transparent` | true | Draw after the opaque scene. False draws among the opaque objects by `renderOrder`. |
| `renderOrder` | 0 | Render order of the mesh. |
| `offset` | none | Polygon offset factor and units, for sprites lying on a surface. |
| `capacity` | 256 | Initial capacity. It must be a positive integer or construction throws `RangeError`. |
| `viewport` | 1 × 1 | A `Vector2` with the drawing area in CSS pixels, needed for `screen` mode. Batches may share one. |
| `color` | tint and opacity | GLSL body of `vec4 spriteColor(vec4 texel, vec4 tint)`. `texel` is premultiplied, `tint` is not. It returns a premultiplied color in the output's encoding. |

### Sprite placement

`SpriteDraw`, what `add` takes (one object can be reused for every call):

| Field | Default | Meaning |
|---|---|---|
| `sprite`, `mode` | — | The picture and its layout, see below. |
| `x`, `y`, `z` | — | The anchor's position in world space. |
| `width`, `height` | The sprite's own size | World units, or CSS pixels in `screen` mode. |
| `anchorX`, `anchorY` | 0.5 | The point of the picture placed at the position, from its top-left corner in picture sizes. It may lie outside 0 to 1. |
| `angle` | 0 | `ground` mode only. Radians turning the picture's right side from +X toward +Z. |
| `axis` | +X | `axis` mode only. A nonzero world direction for the picture's right side. |
| `tint` | white | Linear `{ r, g, b }` multiplying the picture. |
| `opacity` | 1 | 0 to 1. |

| Mode | Layout |
|---|---|
| `camera` | Faces the camera, sized in world units. |
| `ground` | Flat on the ground with the picture's top toward −Z, sized in world units. |
| `screen` | Faces the screen at the same CSS pixel size at any distance. |
| `axis` | Its width runs along `axis`, and it turns around that axis to face the camera. Sized in world units. |

## Sprite layers

`new SpriteKit({ layers?, atlas? })` owns one atlas and one batch per layer. Add its `group` to the scene at the world origin. `layers` replaces the default layers with the game's own names and batch options, and `atlas` takes the atlas options, with `createCanvas` defaulting to the page's canvas elements.

- `add(width, height, scale, draw)` draws into the atlas.
- Each frame, call `begin()`, add sprites to `layers.<name>`, then call `end(width, height)` with the drawing area in CSS pixels. Both must be positive and finite or `end` throws `RangeError`.
- `dispose()` detaches the group and frees the batches and the atlas texture.

The default layers (`SPRITE_LAYERS`), bottom first:

| Layer | Drawn |
|---|---|
| `ground` | Under every model, among the opaque objects without a depth test. The terrain needs a `renderOrder` below −1, or it covers this layer. |
| `raised` | On the surface of a model, such as a bridge or a wall top. Hidden by what stands in front. |
| `world` | Between the models, by depth. |
| `overlay` | Over everything, without a depth test. |

## Portrait drawing

`new PortraitRenderer(renderer, { scene?, samples = 4 })` draws one object at a time offscreen, with a renderer the game may be using for its main view. `scene` holds the lights and defaults to an empty scene. `samples` is the MSAA sample count, capped by the device. It must be a nonnegative integer or construction throws `RangeError`.

`render(subject, camera, width, height = width)` returns `{ data, width, height }`. The data is RGBA8 as in `ImageData`: not premultiplied, top row first, on a transparent background, with the renderer's tone mapping and sRGB encoding applied as on a canvas. The call waits for the pixels. For a camera that frames a subject, see `docs/product/rendering-scene.md` "Portrait framing".

- The subject joins the scene only while it is drawn. It must have no parent, or the call throws `Error`.
- Sizes must be integers from 1 to the device's texture limit, or the call throws `RangeError`.
- **Lost context.** Drawing throws `Error` while the WebGL context is lost, instead of returning an empty picture.
- The renderer's target, clear color, clear alpha and automatic clearing return to what they were, also when drawing throws.
- One target is kept between portraits and replaced when the size changes. `dispose()` frees it and can be repeated. The renderer, scene and lights stay the caller's. Drawing afterwards throws `Error`.

## Portrait cache

`new PortraitCache({ key, create, idle, limit = 512, release? })` keeps images by the text `key(spec)` returns. Specs with the same key share an image, so the key must cover everything the picture depends on.

- `get(spec)` returns the held image or makes one at once with `create(spec, own)`. An error from `create` propagates and nothing is kept.
- `own(resource)` hands a temporary resource to the cache, which disposes it once the image is made or making it fails, last one first. A material shared by many portraits should stay with the game: its shader program would otherwise be linked again for every image.
- Beyond `limit` images the least recently used one is dropped. Only `get` counts as use. `limit` must be a positive integer or construction throws `RangeError`.
- `has(spec)` and `size` report what is held. `invalidate(matches?)` drops the images whose spec matches, or all of them. Images already handed out are not redrawn.
- `release(image)` runs for every image leaving the cache.
- `dispose()` cancels warming and drops every image. `get` and `warm` throw `Error` afterwards.

### Warming

`warm(specs, done?)` makes the missing images in order, one per idle moment, and returns a function that cancels what is left. Keep the list within `limit`.

- An image made meanwhile by `get` is skipped.
- An image that fails throws from its own idle task, and the rest go on. After a lost WebGL context is restored, warm again to make the ones that failed.
- `done` runs once after the last image, even if some failed. When nothing is missing it runs before `warm` returns. It never runs after a cancellation or disposal.

## Portrait Kit

`new PortraitKit(renderer, options)` is a `PortraitCache` that draws with a `PortraitRenderer`. It takes the options of both. `idle` defaults to the browser's idle callback with a 2-second limit, or a 50 ms timer where the browser has none.

`create(spec, stage)` returns the image to keep. `stage.shoot(subject, camera, width, height = width)` draws a portrait and returns it on a canvas of its own, and `stage.own` works like `own` above. `dispose()` also frees the offscreen target. `portraitCanvas(pixels)` copies drawn pixels to a new canvas.

## Reliance on three.js internals

These hold for the versions listed in `docs/product/rendering-unit-batches.md` "Requirements and three.js versions".

- Growing a sprite batch relies on the geometry's disposal clearing the instance limit three.js caches. Were that to change, sprites past the first capacity would silently not draw.
- The sprite shader uses three.js's color conversion functions and logarithmic depth chunks. A missing name fails to compile.
- Portraits get canvas tone mapping and encoding by marking their target as an XR target. Nothing checks this at run time, unlike the support check in `docs/product/rendering-scene.md` "Screen-space outlines".
