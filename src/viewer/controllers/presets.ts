import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string"
import { getCharacterMeshVisibility, getCharacterOptions, getCurrentTheme, gui, guiShadowTexAmount, guiShadowTexThreshold, guiShadowTexTransition, setTheme, updateCharacterMeshVisibility, updateCharacterOutline, updateCharacterPosition, type CharacterOptions, type Theme } from "."
import { scene } from "../scene"
import type { Vector3Like } from "three"
import { deselectCharacter, displayProgress, hideAllDemoItems } from "../"
import type MagiaExedraCharacter3D from "magia-exedra-character-three/character"

const dialogContainer = document.getElementById('preset-dialog-container') as HTMLDivElement
const dialogOverlay = document.getElementById('preset-dialog-overlay') as HTMLDivElement
const dialogTitle = document.getElementById('preset-dialog-title') as HTMLDivElement
const dialogTextarea = document.getElementById('preset-dialog-textarea') as HTMLTextAreaElement
const dialogBtnOk = document.getElementById('preset-dialog-button-ok') as HTMLButtonElement

interface ViewerPreset {
    version: undefined | 1 | 2 | 3
    characters: Array<{
        id: number
        animation?: string
        /** If exists, the character is paused at a timestamp */
        animationTime?: number
        options: CharacterOptions
    }>
    camera: {
        position: Vector3Like
        target: Vector3Like
    }
    theme: Theme
    gui: GuiSaveData
}

interface GuiSaveData {
    controllers?: Record<string, unknown>
    folders?: Record<string, GuiSaveData | undefined>
}

export const PresetVersion = 3
export const presetPattern = '#preset='

/** @returns `true` if copied to clipboard, otherwise `false` */
export async function presetExport(): Promise<boolean> {
    const preset: ViewerPreset = {
        version: PresetVersion,
        characters: scene.characters.map(x => x.character).filter(x => !!x).map(character => ({
            id: character.userData.characterId,
            animation: character.animation.current,
            animationTime: (character.animation.current && character.animation.paused) ? character.animation.time : undefined,
            options: {
                ...getCharacterOptions(character),
                Meshes: getCharacterMeshVisibility(character),
            },
        })),
        camera: {
            position: scene.camera.position,
            target: scene.controls.target,
        },
        theme: getCurrentTheme(),
        gui: gui.save(),
    }

    const guiModelFolders = preset.gui.folders?.Model?.folders
    if (guiModelFolders) {
        delete guiModelFolders['Transform']
        delete guiModelFolders['Outline (Selected model)']
        delete guiModelFolders['Meshes']
    }

    prettyPrintJSON(preset)

    const presetJson = JSON.stringify(preset)
    // console.log(presetJson, presetJson.length)
    const presetQueryParamUncompressed = encodeURIComponent(presetJson)
    // console.log(presetQueryParamUncompressed, presetQueryParamUncompressed.length)
    const presetQueryParam = compressToEncodedURIComponent(presetJson)
    // console.log(presetQueryParam, presetQueryParam.length)
    console.log('JSON:', presetJson.length, ' encodeURIComponent:', presetQueryParamUncompressed.length, ' Compressed:', presetQueryParam.length)

    const presetUrl = getHrefWithoutHash() + presetPattern + presetQueryParam
    try {
        await navigator.clipboard.writeText(presetUrl);
        return true
    } catch (e) {
        await showDialog('Please copy the preset:', presetUrl)
        return false
    }
}

let hasPendingClipboardPermissionApproval = false

export async function presetImport(presetUrl?: string | null, ask = false) {
    let preset
    if (!presetUrl) {
        try {
            if (hasPendingClipboardPermissionApproval) {
                // if the user holds on the permission request and clicks the button twice,
                // revert to manual input immediately
                throw new Error('A clipboard permission request is ongoing')
            }
            hasPendingClipboardPermissionApproval = true
            let clipboardUrl
            try {
                clipboardUrl = await navigator.clipboard.readText()
            } finally {
                hasPendingClipboardPermissionApproval = false
            }
            preset = parsePresetUrl(clipboardUrl)
        } catch (e) {
            console.log('Auto parse clipboard failed, asking user input')
            presetUrl = await showDialog('Enter preset:')
        }
    }

    if (!preset) {
        if (!presetUrl) {
            console.log('User did not enter any preset')
            return
        }
        preset = parsePresetUrl(presetUrl)
    }

    console.log('Parsed user provided preset:')
    prettyPrintJSON(preset)

    const total = preset.characters.length
    if (ask) {
        let askText = ''
        if (preset.version != undefined && preset.version > PresetVersion) {
            askText += `The given preset version (${preset.version}) is newer than the highest supported version (${PresetVersion}). Some parameters will be lost.\n\n`
        }
        askText += `Import preset with ${total} character${total == 1 ? '' : 's'}?`
        if (!window.confirm(askText)) return
    }

    hideAllDemoItems()

    deselectCharacter()
    scene.characters.forEach(x => scene.removeCharacter(x))

    // migrate old version presets
    migratePreset(preset)

    gui.load(preset.gui)
    setTheme(preset.theme)
    scene.camera.position.copy(preset.camera.position)
    scene.controls.target.copy(preset.camera.target)

    let completed = 0

    await Promise.all(preset.characters.map(characterPreset => new Promise<void>(async (resolve, _reject) => {
        let character: MagiaExedraCharacter3D | undefined

        await scene.addCharacter(characterPreset.id, {
            loadProgressCallback() {
                displayProgress(`Loading ${completed} / ${total} models...`)
            },
            loadFinishCallback() {
                if (character) {
                    updateCharacterOutline(character, characterPreset.options)
                    if (characterPreset.options.Meshes) {
                        updateCharacterMeshVisibility(character, characterPreset.options.Meshes)
                    }
                }
                resolve()
            },
        }).then(sceneCharacter => {
            if (!sceneCharacter.character) return
            character = sceneCharacter.character

            updateCharacterPosition(character, characterPreset.options)

            if (characterPreset.animation) {
                character.animation.play(characterPreset.animation, true)
                if (typeof characterPreset.animationTime == 'number') {
                    character.animation.paused = true
                    character.animation.time = characterPreset.animationTime
                }
            }

            completed++
        })
    })))

    displayProgress('')
}

export function parsePresetUrl(presetUrl: string): ViewerPreset {
    let presetQueryParam
    let hashIndex = presetUrl.indexOf(presetPattern)
    if (hashIndex >= 0) {
        presetQueryParam = presetUrl.slice(hashIndex + presetPattern.length)
    } else {
        presetQueryParam = presetUrl
    }

    let preset: ViewerPreset | null | undefined

    // first try raw uncompressed json
    try {
        preset = JSON.parse(presetQueryParam)
    } catch (error) { }

    // then try decompress
    if (!preset) {
        const presetJson = decompressFromEncodedURIComponent(presetQueryParam)
        preset = JSON.parse(presetJson)
    }

    if (!preset) {
        throw new Error('Preset not valid')
    }
    return preset
}

function migratePreset(preset: ViewerPreset): ViewerPreset {
    migrateGuiPreset(preset.gui, preset.version ?? 0)
    return preset
}

function migrateGuiPreset(guiPreset: GuiSaveData, version: number): GuiSaveData {
    if (guiPreset.folders == undefined) return guiPreset
    const guiFolders = guiPreset.folders

    function tryMigrate(maxVersion: number, callback: () => unknown) {
        if (version <= maxVersion) {
            try {
                callback()
                migrationLog(`migrated from version <= ${maxVersion}:`)
                prettyPrintJSON(guiPreset)
            } catch (error) {
                migrationWarn(`failed to migrate from version <= ${maxVersion}:`, error)
            }
        }
    }

    function migrationLog(...params: unknown[]) {
        console.log('[Preset Migration | GUI]', ...params)
    }

    function migrationWarn(...params: unknown[]) {
        console.warn('[Preset Migration | GUI]', ...params)
    }

    // added in commit: 'add color filters, improve lighting' (abd6c689fc51a9a563717666e6e08043e4f1edd7)
    tryMigrate(0, () => {
        // before this version, there is no color filters
        guiFolders.Color = {
            "controllers": {
                "Brightness": 1,
                "Contrast": 1,
                "Saturation": 1
            }
        }
        migrationLog('added color filters with values 1.0')

        const shaderControllers = guiFolders.Shader?.controllers
        if (shaderControllers) {
            // in this version:
            // `ShadowThreshold`, `ShadowTransition` default value changed
            // `ShadowMinLight` was removed
            // `ShadowAmount`   was added
            if (shaderControllers.ShadowMinLight != undefined) {
                shaderControllers.ShadowThreshold = guiShadowTexThreshold.initialValue
                shaderControllers.ShadowTransition = guiShadowTexTransition.initialValue
                shaderControllers.ShadowAmount = guiShadowTexAmount.initialValue
            }
            migrationLog('reset `ShadowThreshold`, `ShadowTransition`, `ShadowAmount` to default value')
        }
    })

    // added in commit: 'add camera rotation, video resolution' (07c07c236b494f69c9b212c795106aa7572233ea)
    tryMigrate(1, () => {
        if (guiFolders.Misc?.controllers) {
            guiFolders.Camera ??= {}
            guiFolders.Camera.controllers ??= {}

            if (guiFolders.Misc.controllers.FOV != undefined) {
                guiFolders.Camera.controllers.FOV = guiFolders.Misc.controllers.FOV
            }
            migrationLog('Misc.FOV -> Camera.FOV')
            if (guiFolders.Misc.controllers.CameraFullscreen != undefined) {
                guiFolders.Camera.controllers.CameraFullscreen = guiFolders.Misc.controllers.CameraFullscreen
            }
            migrationLog('Misc.CameraFullscreen -> Camera.CameraFullscreen')
        }

        // in commit 'add self shadows' (fa430ca5b743e85b17cec965d2aa148143159e13):
        // some GUI entries was renamed but version is still 1:
        // ShadowPreMix     -> ShadowTexPreMix
        // ShadowThreshold  -> ShadowTexThreshold
        // ShadowTransition -> ShadowTexTransition
        // ShadowAmount     -> ShadowTexAmount
        if (guiFolders.Shader?.controllers) {
            const shaderControllers = guiFolders.Shader?.controllers

            function migrateIfNotExist(newProp: string, oldProp: string) {
                if (shaderControllers[newProp] == undefined && shaderControllers[oldProp] != undefined) {
                    shaderControllers[newProp] = shaderControllers[oldProp]
                    migrationLog(`'Shader.${oldProp}' -> 'Shader.${newProp}'`)
                }
            }

            migrateIfNotExist('ShadowTexPreMix', 'ShadowPreMix')
            migrateIfNotExist('ShadowTexThreshold', 'ShadowThreshold')
            migrateIfNotExist('ShadowTexTransition', 'ShadowTransition')
            migrateIfNotExist('ShadowTexAmount', 'ShadowAmount')

            migrationLog('migrated `Shadow` -> `ShadowTex` renames in version 1')
        }
    })

    tryMigrate(2, () => {
        // in commit 'allow adjust shadow camera' (4fae15843ed89ab13f098ac242376c6c40e28d66):
        // shadow controls were moved out from 'Shader' folder to 'Shadow' folder, but preset version is still 2
        if (guiFolders.Shadow == undefined) {
            function migrateIfOldExist(prop: string) {
                const shaderControllers = guiFolders.Shader?.controllers
                if (!shaderControllers) return
                const oldValue = shaderControllers[prop];
                if (oldValue != undefined) {
                    guiFolders.Shadow ??= {}
                    guiFolders.Shadow.controllers ??= {}
                    guiFolders.Shadow.controllers[prop] = oldValue
                    migrationLog(`'Shader.${prop}' -> 'Shadow.${prop}'`)
                }
            }

            migrateIfOldExist('ShadowEnabled')
            migrateIfOldExist('ShadowType')
            migrateIfOldExist('ShadowResolution')
            migrateIfOldExist('ShadowBias')
            migrateIfOldExist('FloorShadowOpacity')
            migrateIfOldExist('ShadowAlphaTest')

            migrationLog('migrated `Shader` -> `Shadow` folder moves in version 2')
        }

        // `Characters (Global)` was moved to `Model` -> `Outline (All models)`
        const characterGlobalFolder = guiFolders['Characters (Global)']
        if (characterGlobalFolder != undefined && guiFolders.Model?.folders?.['Outline (All models)'] == undefined) {
            guiFolders.Model ??= {}
            guiFolders.Model.folders ??= {}
            guiFolders.Model.folders['Outline (All models)'] = characterGlobalFolder
            migrationLog('`Characters (Global)` -> Model.`Outline (All models)`')
        }

        // Lighting.BgColor -> Color.BgColor
        if (guiFolders.Lighting?.controllers?.BgColor != undefined && guiFolders.Color?.controllers?.BgColor == undefined) {
            guiFolders.Color ??= {}
            guiFolders.Color.controllers ??= {}
            guiFolders.Color.controllers.BgColor = guiFolders.Lighting.controllers.BgColor
            migrationLog('Lighting.BgColor -> Color.BgColor')
        }
    })

    return guiPreset
}

export function getHrefWithoutHash() {
    return location.origin + location.pathname + location.search
}

export function prettyPrintJSON(obj: object | string) {
    if (typeof obj == 'object') {
        console.log(JSON.stringify(obj, undefined, 2))
    } else {
        console.log(JSON.stringify(JSON.parse(obj), undefined, 2))
    }
}

async function showDialog(title: string, text?: string): Promise<string | undefined> {
    return new Promise(resolve => {
        dialogTitle.textContent = title
        dialogContainer.style.removeProperty('display')

        dialogTextarea.value = text || ''
        dialogTextarea.select()

        dialogBtnOk.onclick = () => {
            resolve(dialogTextarea.value)
            dialogContainer.style.display = 'none'
        }

        dialogOverlay.onclick = () => {
            resolve(undefined)
            dialogContainer.style.display = 'none'
        }
    })
}

Object.assign(window, { presetExport, presetImport, getHrefWithoutHash })
