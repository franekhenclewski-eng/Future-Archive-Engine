#!/usr/bin/env bash
# Fetch the CC0 MakeHuman base assets used by the Blender character builder (src/engines/cycles) into assets/cache/makehuman/ (gitignored).
# Every file is pinned by sha256: a changed upstream file is rejected, never used silently.
# Licence: the MakeHuman *assets* (mesh, targets, skeleton, weights) are CC0 1.0 (LICENSE.md, section C, and the
# header of every file: "explicitly released as CC0 in september 2020"). MakeHuman's code (AGPL) is NOT used.
# Size: about 7.8 MB.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/assets/cache/makehuman"
BASE="https://raw.githubusercontent.com/makehumancommunity/makehuman/master/makehuman/data"
LICENSE_URL="https://raw.githubusercontent.com/makehumancommunity/makehuman/master/LICENSE.md"
LICENSE_SHA="edd99571ca62698f78c943fd4fffb159a413c315fa0d4819d3cec5cadaf8b4f1"
mkdir -p "$DEST/targets"

fetch() { # <local path> <remote url> <sha256>
  local out="$DEST/$1" url="$2" sha="$3"
  if [[ -f "$out" ]] && echo "$sha  $out" | sha256sum -c --status; then return 0; fi
  curl -fsSL --retry 3 -o "$out.part" "$url"
  if ! echo "$sha  $out.part" | sha256sum -c --status; then
    echo "sha256 mismatch for $1 (upstream changed?) — refusing to use it" >&2
    rm -f -- "$out.part"
    exit 1
  fi
  mv -- "$out.part" "$out"
}

fetch LICENSE.md "$LICENSE_URL" "$LICENSE_SHA"
while read -r local remote sha; do
  fetch "$local" "$BASE/$remote" "$sha"
done <<'PINS'
base.obj 3dobjs/base.obj 8e761e6624b8f54536409135d1636da63b32486a90d4897f84e121d144f6fb4c
default.mhskel rigs/default.mhskel 99f179bce0aa850b45d4191a1d0d234c5851f881c057439470ded3bddf729a24
default_weights.mhw rigs/default_weights.mhw 0f3641d651ae3d00ad6b4ccee43142edb109d3bd909d27d9e4139ef1beed8625
targets/african-female-young.target targets/macrodetails/african-female-young.target 92d61eeb3c164b421fd5a7c3537ee45e7e1a51de4d49bf312e19c3df2be1d8fc
targets/african-male-young.target targets/macrodetails/african-male-young.target 894abc1fbb3d28543a51fef16f89d5d4bdf9aa2e1534413339811a3d47818b7d
targets/asian-female-young.target targets/macrodetails/asian-female-young.target 095fe79694fa19e1fe98d93009ec116199bd524e081c640351a10eccf2cca1eb
targets/asian-male-young.target targets/macrodetails/asian-male-young.target ed2e8c191cb6b87b4a2d97c80486acb2604fa549316c7aa2a738a5d5a14334dc
targets/caucasian-female-young.target targets/macrodetails/caucasian-female-young.target 118379f6e8ba9266247fdb8788a20e1df40a239f97ced0b9905bcbcc74f6e820
targets/caucasian-male-young.target targets/macrodetails/caucasian-male-young.target 70e228ba7164737dae664454394536fc5935fa48d333c1a97d77e2dc6eacc5f5
targets/female-young-averagemuscle-averageweight-idealproportions.target targets/macrodetails/proportions/female-young-averagemuscle-averageweight-idealproportions.target 0a3bd099b7a88150d56d68b69c07d3d3538cb57279e0e775d13f19d3dc3e339d
targets/female-young-averagemuscle-averageweight-maxheight.target targets/macrodetails/height/female-young-averagemuscle-averageweight-maxheight.target 3baacc70187410ebba2b62c56a53775266ab859b7844d47e658d36ee78493621
targets/female-young-averagemuscle-averageweight-minheight.target targets/macrodetails/height/female-young-averagemuscle-averageweight-minheight.target 375857dff927f67da53786fc5ac0545c473f4959e3b326727b6b91f49ebdd2e3
targets/male-young-averagemuscle-averageweight-idealproportions.target targets/macrodetails/proportions/male-young-averagemuscle-averageweight-idealproportions.target 7bbd790604c908417ff8ca11e566e3577508d92a4f397a2ace0f89f4cc3aa373
targets/male-young-averagemuscle-averageweight-maxheight.target targets/macrodetails/height/male-young-averagemuscle-averageweight-maxheight.target 3baacc70187410ebba2b62c56a53775266ab859b7844d47e658d36ee78493621
targets/male-young-averagemuscle-averageweight-minheight.target targets/macrodetails/height/male-young-averagemuscle-averageweight-minheight.target 76a79d873dc0820ae336645903591f8e6a8adc69865210a6a66f49908caa810b
targets/universal-female-young-averagemuscle-averageweight.target targets/macrodetails/universal-female-young-averagemuscle-averageweight.target 4ba5396ddabda448ece15650a566fbebfbb10239256ccb201e8f883429e12249
targets/universal-female-young-averagemuscle-minweight.target targets/macrodetails/universal-female-young-averagemuscle-minweight.target e53a4afc87ac2703460a59e8290b1111478aeee5c02ece6735328c1f8c62eb63
targets/universal-female-young-maxmuscle-averageweight.target targets/macrodetails/universal-female-young-maxmuscle-averageweight.target 2e56b09b44a8497b927585447fdaac5ea7293521d1f3a3df1059495873c53f4e
targets/universal-male-young-averagemuscle-averageweight.target targets/macrodetails/universal-male-young-averagemuscle-averageweight.target 4ba5396ddabda448ece15650a566fbebfbb10239256ccb201e8f883429e12249
targets/universal-male-young-averagemuscle-minweight.target targets/macrodetails/universal-male-young-averagemuscle-minweight.target fac0d53b7051f4d1f06230d0b419e916eb5bae5ce67c031a9998fdde05229755
targets/universal-male-young-maxmuscle-averageweight.target targets/macrodetails/universal-male-young-maxmuscle-averageweight.target c171ff9cc95e96273beb3e3b1969a01988c2d4982ebc6fe04bf81cf72ee3b295
PINS
echo "MakeHuman CC0 assets OK in $DEST"
