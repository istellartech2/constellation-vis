import * as THREE from "three";
import { EARTH_ASSETS, resolveProgressiveTexture, type ResolvedLayeredEarthAssets } from "./earthTextures";
import type { EarthTextureSet } from "./earthTextureSet";

const NO_DATA = [0, 0, 0, 0] as const;
const ALL_WATER = [255, 255, 255, 255] as const;
/** Share of the day map kept visible on the night side (before the per-map `night` factor). */
export const NIGHT_LIFT = 0.12;
const DEEP_OCEAN = [10, 26, 56, 255] as const;

export class EarthMaterials {
  readonly sunDirection = new THREE.Vector3(1, 0, 0);
  private readonly textures: EarthTextureSet;
  private readonly brightEarth: boolean;

  constructor(textures: EarthTextureSet, brightEarth: boolean) {
    this.textures = textures;
    this.brightEarth = brightEarth;
  }

  borders(whiteBackground: boolean) {
    // Unlit so the lines stay readable on the night side, like the graticule.
    const material = new THREE.MeshBasicMaterial({
      color: whiteBackground ? 0x2b3440 : 0xe6edf5,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    material.alphaMap = this.textures.load(EARTH_ASSETS.countryBorders, (texture) => {
      material.alphaMap = texture;
    });
    return material;
  }

  monochrome(paperAtlas: boolean, textureSize: number) {
    // Reuse the data mask without loading day imagery, clouds, or city lights.
    const oceanMask: THREE.IUniform<THREE.Texture> = { value: null! };
    oceanMask.value = this.textures.load(
      resolveProgressiveTexture(EARTH_ASSETS.oceanMask, textureSize),
      (texture) => {
        oceanMask.value = texture;
      },
      THREE.NoColorSpace,
      // Land until the mask arrives, so the globe is not drawn as ocean.
      NO_DATA,
    );
    const borderMask: THREE.IUniform<THREE.Texture> = { value: null! };
    borderMask.value = this.textures.load(EARTH_ASSETS.countryBorders, (texture) => {
      borderMask.value = texture;
    });
    const material = new THREE.ShaderMaterial({
      uniforms: {
        oceanMask,
        borderMask,
        showBorders: { value: true },
        borderColor: { value: new THREE.Color(paperAtlas ? "#88939c" : "#b6c4d6") },
        oceanColor: { value: new THREE.Color(paperAtlas ? "#f6f7f7" : "#03050a") },
        landColor: { value: new THREE.Color(paperAtlas ? "#c4cacd" : "#727984") },
        paperAtlas: { value: paperAtlas },
        sunDirection: { value: this.sunDirection },
        brightEarth: { value: this.brightEarth },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vViewNormal;
        varying vec3 vViewPosition;
        void main() {
          vUv = uv;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vViewNormal = normalize(normalMatrix * normal);
          vViewPosition = -(modelViewMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D oceanMask;
        uniform sampler2D borderMask;
        uniform bool showBorders;
        uniform vec3 borderColor;
        uniform vec3 oceanColor;
        uniform vec3 landColor;
        uniform vec3 sunDirection;
        uniform bool brightEarth;
        uniform bool paperAtlas;
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vViewNormal;
        varying vec3 vViewPosition;
        void main() {
          // White denotes water; smooth the mask to suppress inland noise.
          float water = smoothstep(0.15, 0.85, texture2D(oceanMask, vUv).r);
          float daylight = max(dot(normalize(vWorldNormal), normalize(sunDirection)), 0.0);
          // Keep the continents legible on the night side, too.
          float shade = brightEarth ? 1.0 : 0.55 + 0.45 * daylight;
          float border = showBorders ? texture2D(borderMask, vUv).r * (1.0 - water) : 0.0;
          vec3 land = mix(landColor, borderColor, border * (paperAtlas ? 0.26 : 0.4));
          vec3 surface = mix(land * shade, oceanColor, water);
          if (paperAtlas) {
            // A quiet, camera-relative edge keeps the globe legible on both
            // backgrounds without hiding the map on the simulated night side.
            float facing = max(dot(normalize(vViewNormal), normalize(vViewPosition)), 0.0);
            float paperShade = brightEarth ? 1.0 : 0.91 + 0.09 * smoothstep(0.0, 0.6, facing);
            surface = mix(land, oceanColor, water) * paperShade;
          }
          gl_FragColor = vec4(surface, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    return material;
  }

  surface(assets: ResolvedLayeredEarthAssets) {
    const brightEarth = this.brightEarth;
    // Even out the two day maps, under the sun and under flat "bright earth" light.
    const { glint, night } = brightEarth ? { glint: 1, night: 1 } : assets.lighting;
    const albedo = brightEarth ? assets.lighting.bright : assets.lighting.albedo;
    const material = new THREE.MeshPhongMaterial({
      color: new THREE.Color().setScalar(albedo),
      emissive: new THREE.Color("#394754"),
      emissiveIntensity: (brightEarth ? 0.04 : 0.07) * albedo,
      // Bright enough for a visible sun glint on the oceans (the specular map
      // masks it to water), soft enough to stay a highlight, not a hotspot.
      specular: new THREE.Color(brightEarth ? "#1e2833" : "#1e262e").multiplyScalar(brightEarth ? 1 : glint * 0.5),
      shininess: brightEarth ? 85 : 400,
      // Terrain only reads where light grazes it, so this mostly shows near
      // the terminator; under flat "bright earth" lighting it would be noise.
      bumpScale: brightEarth ? 0 : 2.2,
    });
    const dayMap = this.textures.load(assets.dayMap, (texture) => {
      material.map = texture;
      material.emissiveMap = texture;
    }, THREE.SRGBColorSpace, DEEP_OCEAN);
    material.map = dayMap;
    material.emissiveMap = dayMap;
    material.specularMap = this.textures.load(assets.oceanMask, (texture) => {
      material.specularMap = texture;
    }, THREE.NoColorSpace, ALL_WATER);
    if (!brightEarth) {
      material.bumpMap = this.textures.load({ initial: assets.reliefMap }, (texture) => {
        material.bumpMap = texture;
      }, THREE.NoColorSpace, NO_DATA);
    }

    if (!brightEarth) {
      material.onBeforeCompile = (shader) => {
        shader.uniforms.sunDirection = { value: this.sunDirection };
        shader.uniforms.nightLift = { value: NIGHT_LIFT * night };
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vSunWorldNormal;")
          .replace(
            "#include <beginnormal_vertex>",
            "#include <beginnormal_vertex>\nvSunWorldNormal = normalize(mat3(modelMatrix) * objectNormal);",
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
            uniform vec3 sunDirection;
            uniform float nightLift;
            varying vec3 vSunWorldNormal;
            // Filmic curve (Narkowicz's ACES fit) for the globe alone, so user
            // colours on satellites and lines are not tone-mapped.
            vec3 earthFilmic(vec3 x) {
              return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
            }`,
          )
          // three's Blinn-Phong uses a Schlick Fresnel that rises to white at
          // grazing angles whatever the specular colour, which drew a white
          // blob on the limb. Let the specular colour alone set the glint.
          .replace(
            "#include <lights_phong_pars_fragment>",
            `vec3 earthGlintBRDF(const in vec3 lightDir, const in vec3 viewDir, const in vec3 normal,
                const in vec3 specularColor, const in float shininess) {
              vec3 halfDir = normalize(lightDir + viewDir);
              return specularColor * 0.25 * D_BlinnPhong(shininess, saturate(dot(normal, halfDir)));
            }
            ${THREE.ShaderChunk.lights_phong_pars_fragment.replace("BRDF_BlinnPhong(", "earthGlintBRDF(")}`,
          )
          .replace(
            "#include <lights_fragment_end>",
            `#include <lights_fragment_end>
            // Fade the glint at the limb, where Blinn-Phong smears it into a streak.
            reflectedLight.directSpecular *= smoothstep(0.05, 0.4, dot(normal, normalize(vViewPosition)));`,
          )
          .replace(
            "#include <opaque_fragment>",
            `float sunCos = dot(normalize(vSunWorldNormal), normalize(sunDirection));
            // Sunlight near the terminator crosses the most air: warm and dim it.
            float dusk = smoothstep(-0.06, 0.06, sunCos) * (1.0 - smoothstep(0.06, 0.32, sunCos));
            outgoingLight *= mix(vec3(1.0), vec3(1.0, 0.66, 0.42), dusk * 0.6);
            // Keep the night side readable: a flat share of the day map where
            // the sun is down (the city lights layer adds on top).
            outgoingLight += diffuseColor.rgb * nightLift * (1.0 - smoothstep(-0.15, 0.1, sunCos));
            // Daylight scattered by the air: a faint blue over the oceans
            // (specularStrength is the water mask), barely any over land so
            // the photo stays crisp, slightly thicker toward the limb.
            float limb = 1.0 - max(dot(normal, normalize(vViewPosition)), 0.0);
            outgoingLight += vec3(0.006, 0.017, 0.042) * sqrt(max(sunCos, 0.0))
              * mix(0.15, 1.0, specularStrength) * (1.0 + 0.7 * limb);
            outgoingLight = earthFilmic(outgoingLight * 1.1);
            #include <opaque_fragment>`,
          );
      };
    } else {
      // Flat light leaves the photo's near-black oceans black; give all water
      // the same faint blue the sunlit side gets from the air.
      material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <opaque_fragment>",
          `outgoingLight += vec3(0.010, 0.028, 0.068) * specularStrength;
          #include <opaque_fragment>`,
        );
      };
    }
    return material;
  }

  clouds(assets: ResolvedLayeredEarthAssets) {
    const material = new THREE.MeshPhongMaterial({
      color: 0xfafcff,
      transparent: true,
      opacity: this.brightEarth ? 0.24 : 0.62,
      depthWrite: false,
      side: THREE.DoubleSide,
      shininess: 8,
    });
    const cloudMap = this.textures.load(assets.cloudsMap, (texture) => {
      material.map = texture;
      material.alphaMap = texture;
    }, THREE.SRGBColorSpace);
    material.map = cloudMap;
    material.alphaMap = cloudMap;
    return material;
  }

  nightLights(assets: ResolvedLayeredEarthAssets) {
    const lightsMap: THREE.IUniform<THREE.Texture> = { value: null! };
    lightsMap.value = this.textures.load(assets.lightsMap, (texture) => {
      lightsMap.value = texture;
    }, THREE.SRGBColorSpace, NO_DATA);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        lightsMap,
        sunDirection: { value: this.sunDirection },
        intensity: { value: this.brightEarth ? 0.16 : 0.95 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorldNormal;

        void main() {
          vUv = uv;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D lightsMap;
        uniform vec3 sunDirection;
        uniform float intensity;
        varying vec2 vUv;
        varying vec3 vWorldNormal;

        void main() {
          vec3 mapColor = texture2D(lightsMap, vUv).rgb;
          float diffuse = dot(normalize(vWorldNormal), normalize(sunDirection));
          float nightMask = 1.0 - smoothstep(0.02, 0.42, diffuse);
          float luminance = dot(mapColor, vec3(0.299, 0.587, 0.114));
          float boosted = pow(luminance, 0.68);
          float alpha = boosted * nightMask * intensity;
          gl_FragColor = vec4(mapColor * nightMask * intensity * 1.08, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    return material;
  }

  atmosphere(darkMonochrome: boolean) {
    const outer = this.atmosphereLayer(darkMonochrome, {
      side: THREE.BackSide,
      scale: darkMonochrome ? 1.018 : 1.055,
      glowStrength: darkMonochrome ? 0.25 : this.brightEarth ? 0.14 : 0.22,
      sunFloor: darkMonochrome ? 0.8 : 0.22,
      fresnelPower: 2.6,
      color: darkMonochrome ? "#2d8bd4" : "#4f97ff",
    });
    const inner = this.atmosphereLayer(darkMonochrome, {
      side: THREE.FrontSide,
      scale: darkMonochrome ? 1.003 : 1.016,
      glowStrength: darkMonochrome ? 0.3 : this.brightEarth ? 0.045 : 0.08,
      sunFloor: darkMonochrome ? 0.8 : 0.32,
      fresnelPower: darkMonochrome ? 4.0 : 1.35,
      color: darkMonochrome ? "#2d8bd4" : "#a8d4ff",
    });
    return [outer, inner];
  }

  private atmosphereLayer(darkMonochrome: boolean, options: {
    side: THREE.Side;
    scale: number;
    glowStrength: number;
    sunFloor: number;
    fresnelPower: number;
    color: string;
  }) {
    const material = new THREE.ShaderMaterial({
      defines: darkMonochrome ? { DARK_MONOCHROME: 1 } : {},
      uniforms: {
        sunDirection: { value: this.sunDirection },
        glowStrength: { value: options.glowStrength },
        atmosphereColor: { value: new THREE.Color(options.color) },
        sunFloor: { value: options.sunFloor },
        fresnelPower: { value: options.fresnelPower },
      },
      vertexShader: `
        varying vec3 vWorldPosition;
        varying vec3 vWorldNormal;

        void main() {
          vec4 worldPosition = modelMatrix * vec4(position, 1.0);
          vWorldPosition = worldPosition.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * worldPosition;
        }
      `,
      fragmentShader: `
        uniform vec3 sunDirection;
        uniform vec3 atmosphereColor;
        uniform float glowStrength;
        uniform float sunFloor;
        uniform float fresnelPower;
        varying vec3 vWorldPosition;
        varying vec3 vWorldNormal;

        void main() {
          vec3 normalDir = normalize(vWorldNormal);
          vec3 viewDir = normalize(cameraPosition - vWorldPosition);
          float fresnel = pow(1.0 - max(dot(viewDir, normalDir), 0.0), fresnelPower);
          float sunAmount = sunFloor + (1.0 - sunFloor) * max(dot(normalDir, normalize(sunDirection)), 0.0);
          float alpha = fresnel * sunAmount * glowStrength;
          #ifndef DARK_MONOCHROME
            // The limb over the terminator glows orange, as at sunrise/sunset.
            float sunCos = dot(normalDir, normalize(sunDirection));
            float dusk = exp(-pow(sunCos / 0.22, 2.0));
            vec3 glowColor = mix(atmosphereColor, vec3(1.0, 0.56, 0.3), dusk * 0.7);
            alpha *= 1.0 + 0.6 * dusk;
          #endif
          #ifdef DARK_MONOCHROME
            // AdditiveBlending applies alpha; output the blue tint only once.
            gl_FragColor = vec4(atmosphereColor, alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          #else
            gl_FragColor = vec4(glowColor * alpha, alpha);
          #endif
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: options.side,
      depthWrite: false,
    });
    return { material, scale: options.scale };
  }
}
