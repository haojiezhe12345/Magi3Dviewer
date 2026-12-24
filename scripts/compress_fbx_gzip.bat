if exist "..\magia-exedra-character-three\models" (
    pushd "..\magia-exedra-character-three\models"
) else if exist "magia-exedra-character-three\models" (
    pushd "magia-exedra-character-three\models"
) else (
    echo Model folder not found
    goto end
)

for /R %%F in ("*fbx") do (
    7z a -tgzip %%F.gz %%F
)

popd

:end
