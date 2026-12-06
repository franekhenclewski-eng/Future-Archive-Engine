#!/usr/bin/env bash
# Fetch the CC0 MakeHuman base assets used by the Blender character builder (src/engines/cycles) into assets/cache/makehuman/ (gitignored).
# Every file is pinned by sha256: a changed upstream file is rejected, never used silently.
# Licence: the MakeHuman *assets* (mesh, targets, skeleton, weights) are CC0 1.0 (LICENSE.md, section C, and the
# header of every file: "explicitly released as CC0 in september 2020"). MakeHuman's code (AGPL) is NOT used.
# Size: about 7.8 MB, plus 3.4 MB of generation targets, 5.5 MB of age targets, and the 281 MB system asset pack
# (cached outside the repository) for the head proxies.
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
# Generation targets (Stage 2 body and head generator, src/engines/character/generation/blender/body_gen.py): the full
# muscle x weight macro grid, measure (bust/waist/hips), torso V shape, face, hand. Same licence and evidence (CC0
# header in every file). A separate block on purpose: the first block is the Cycles production asset key
# (cyclesAssetPinsHash), which these files do not enter.
while read -r local remote sha; do
  fetch "$local" "$BASE/$remote" "$sha"
done <<'GENPINS'
targets/universal-female-young-minmuscle-minweight.target targets/macrodetails/universal-female-young-minmuscle-minweight.target 856167f0a03efedd69f91e1cbad065957c8e8fef6acaaaf5b85a32b0f018fa67
targets/universal-female-young-minmuscle-averageweight.target targets/macrodetails/universal-female-young-minmuscle-averageweight.target ab588aadac1ce474969f38b3dbc08c2dc081e861a223f70250e5cae135d054a3
targets/universal-female-young-minmuscle-maxweight.target targets/macrodetails/universal-female-young-minmuscle-maxweight.target 66600ccaea3d4c54b1427c81f49160a7cbb2794fbcb7a695ec6e6a4743d72364
targets/universal-female-young-averagemuscle-maxweight.target targets/macrodetails/universal-female-young-averagemuscle-maxweight.target 3648e7f9b34d947726161b563b90ba92b29860bac4c4f82aea3cec37bad2bb4e
targets/universal-female-young-maxmuscle-minweight.target targets/macrodetails/universal-female-young-maxmuscle-minweight.target 05351f0063429f4e1e484501b73997a6fb129b93939db355d108f98d5479fb10
targets/universal-female-young-maxmuscle-maxweight.target targets/macrodetails/universal-female-young-maxmuscle-maxweight.target 1b4600abf475b517db2379338a4d36a5f77fb1ad94fd0b210451bfeaa9e7e9b6
targets/universal-male-young-minmuscle-minweight.target targets/macrodetails/universal-male-young-minmuscle-minweight.target 3af713db636eb41f32af5010981bad30efe743a3ab1d4a61c619c664b610a51a
targets/universal-male-young-minmuscle-averageweight.target targets/macrodetails/universal-male-young-minmuscle-averageweight.target aa2bd57c3d82cbcbaee3f35e75c7d03952bbb9624003d7ee6f1aa50e04bfa5ba
targets/universal-male-young-minmuscle-maxweight.target targets/macrodetails/universal-male-young-minmuscle-maxweight.target 14580444f1480b1c6b396973f8c040cc36e5ca8914addf17d11c5a023a958de2
targets/universal-male-young-averagemuscle-maxweight.target targets/macrodetails/universal-male-young-averagemuscle-maxweight.target 3e77ff5a07a9b870db5226507e1cf8a295f0e09c109fb72142770f5f50427b5e
targets/universal-male-young-maxmuscle-minweight.target targets/macrodetails/universal-male-young-maxmuscle-minweight.target 5873f11edc96fde72a79ec35fa1d292a6a1a594b5eadfd82d59faf48834561de
targets/universal-male-young-maxmuscle-maxweight.target targets/macrodetails/universal-male-young-maxmuscle-maxweight.target 95392741389537889a37dc67a7d8453c93b30f27131e3e622bee3f30d1d8738c
targets/measure-bust-circ-decr.target targets/measure/measure-bust-circ-decr.target 3d4c9f8c7d084e4d6c35ffc3a798bc35bdbe80fd56929d03e0c6f1b31ec5c736
targets/measure-bust-circ-incr.target targets/measure/measure-bust-circ-incr.target 46394c7f9cdfac31654f14950b57bbfb874c9a2fa68e48c9cc3e7bba619b75f4
targets/measure-waist-circ-decr.target targets/measure/measure-waist-circ-decr.target 6a976bd7819fa037a290b381bb3e04dfd04220dddeac194c476472295d2baba8
targets/measure-waist-circ-incr.target targets/measure/measure-waist-circ-incr.target 4949212ec9a5e227b177a029ee42b0be3fd3b273a211bc91c6f4d4dbf0334856
targets/measure-hips-circ-decr.target targets/measure/measure-hips-circ-decr.target 8a98e80047ab89148d60067aad3b452ce715eadcaf7a1e28402140dd1ac8fb11
targets/measure-hips-circ-incr.target targets/measure/measure-hips-circ-incr.target e4294db231dd3283680e6be4b9d3d8d81aa7c575a32f937f8d0751b1ec3d6512
targets/torso-vshape-decr.target targets/torso/torso-vshape-decr.target f9da55d42731ef5fcfeaa9a473d84044cd7d19076c67dab5139cf001e85b09b2
targets/head-scale-vert-decr.target targets/head/head-scale-vert-decr.target 928f8900b8955ec72659156e3153c00cdd2e55ba23eaaab7f8eeee7a5e64f528
targets/head-scale-horiz-decr.target targets/head/head-scale-horiz-decr.target cadb55b340cb94e96131860beb68b2e46204fccc7ee8f963f66cc9d22b03af0c
targets/chin-width-decr.target targets/chin/chin-width-decr.target ac081bd1652c203fc8973f20988a868a423a49f1fe6449cb974727fd46c26af1
targets/chin-prominent-decr.target targets/chin/chin-prominent-decr.target 071afc623e6feb38afa5dde7abca83710c062bf1281e30a51fa42a6fbacfc00e
targets/chin-height-decr.target targets/chin/chin-height-decr.target acf83b5b7f2d6665f19d0d91205472878c23ab78b3f43d48420f75afe8e82818
targets/chin-bones-decr.target targets/chin/chin-bones-decr.target fc54c1572b2562b095e5a5e48882bab16c1b24e64b106b2d54e6be64ce20121c
targets/l-cheek-bones-decr.target targets/cheek/l-cheek-bones-decr.target 0da776725aabc2cbc602d805e50d0dfbc98b0519a0d65f21b7e6f133562e56f9
targets/r-cheek-bones-decr.target targets/cheek/r-cheek-bones-decr.target a336b46fe613d85763fb01ca79758039b15daef1930600e36dc420e799b683d4
targets/nose-scale-vert-decr.target targets/nose/nose-scale-vert-decr.target a154747135740f63f60df812024fcde24df2a6713effa3c6f27797aeee7d3311
targets/nose-scale-horiz-decr.target targets/nose/nose-scale-horiz-decr.target 1227e6f513d202585e40045fe4234778597bb591ac492e7f9313347cd9a9f2ec
targets/mouth-scale-horiz-decr.target targets/mouth/mouth-scale-horiz-decr.target 07a9ef160755467a470bd0a1df035143d83ebddbc12e4612e69e93a64644405c
targets/mouth-lowerlip-volume-decr.target targets/mouth/mouth-lowerlip-volume-decr.target 45f1fe355546cdaa86581512810ee1cd2c6971ac67ffb46d3391ac438e539d15
targets/mouth-upperlip-volume-decr.target targets/mouth/mouth-upperlip-volume-decr.target 20b285d94ecb62cf605907d65659ab11ff760dbb938ba9ae7fc13429b1e3ba16
targets/l-eye-scale-decr.target targets/eyes/l-eye-scale-decr.target a66719f1a42badd955fb0c725ac453969d7fda05cc6e4f4770d388b076703dc7
targets/r-eye-scale-decr.target targets/eyes/r-eye-scale-decr.target f43ba41146723a192c755330aa8baa77b638bc28f3736c448e5ce72e8a588f32
targets/l-ear-scale-decr.target targets/ears/l-ear-scale-decr.target dbe6da6a32a278887bd851c1ce8a3cc8be36e2c833d033afc043a865f171583c
targets/r-ear-scale-decr.target targets/ears/r-ear-scale-decr.target aae4f2455ace56046d1e58fff9a83fea220cd722e24727af352fbaf376a2bb35
targets/l-hand-fingers-length-decr.target targets/armslegs/l-hand-fingers-length-decr.target c250ec553e173f240250713af34587dc5d577bfd0828a7f863fc0316e2e21ba4
targets/r-hand-fingers-length-decr.target targets/armslegs/r-hand-fingers-length-decr.target 9a73335aaa70960e850feb13dc505fdf9b5554e370cfc02e238a7dc590faab01
targets/l-hand-fingers-diameter-decr.target targets/armslegs/l-hand-fingers-diameter-decr.target 840202f321faf16ac1d5be7226f8be143fa29f239aadb4ed16deb1abbb784861
targets/r-hand-fingers-diameter-decr.target targets/armslegs/r-hand-fingers-diameter-decr.target 70285ebf2151020a4f6601ee31dfad10b5db1e13af6f63746a0e3eb98cffebbe
targets/torso-vshape-incr.target targets/torso/torso-vshape-incr.target 9d0ac9eec39a14d51d7db50e48292b3db67aed9b91e654b379f4dbe348644684
targets/head-scale-vert-incr.target targets/head/head-scale-vert-incr.target d9560ee80b9125da34cc95ece61192a295ab53c50a314c0084ddb3b0f38cc7d6
targets/head-scale-horiz-incr.target targets/head/head-scale-horiz-incr.target 31830f645c194c9451cb5f59cffb8e1d2a1c8fb215afb0c2ab36028b2c24570d
targets/chin-width-incr.target targets/chin/chin-width-incr.target deef506bfe1883d9d4c38667332c9970785226566efbae4724fd3d60c02efcf4
targets/chin-prominent-incr.target targets/chin/chin-prominent-incr.target d2493ca5f69aabeb8557d77a56c49cfcf2062ff90c0cad03073d87990d11448b
targets/chin-height-incr.target targets/chin/chin-height-incr.target 8b13d4a1e0f4b105cb51a346cd8a3618c9349e620d0197cc442905e83de8ae53
targets/chin-bones-incr.target targets/chin/chin-bones-incr.target 245b7a9506a10d5828531922ab2ec6da0e813f71bd995dae48c9a4dfad171a49
targets/l-cheek-bones-incr.target targets/cheek/l-cheek-bones-incr.target 244ffa39d2d2db94ff15130719346b4cae2236bf2a309c5682eac352da06be50
targets/r-cheek-bones-incr.target targets/cheek/r-cheek-bones-incr.target a393f67acce21568ab832091daadab267685d464492647cb0c4e8cb5af58c4c9
targets/nose-scale-vert-incr.target targets/nose/nose-scale-vert-incr.target b87163e4272d77bcdb7b51328504167f71a7a47b630dc9b13da9c68e0f06c20f
targets/nose-scale-horiz-incr.target targets/nose/nose-scale-horiz-incr.target cc319e3ddb0523fa2b563dcfc840cf2f915a890abe5612009a0becebecd3c5ae
targets/mouth-scale-horiz-incr.target targets/mouth/mouth-scale-horiz-incr.target ccfc39cca249883ebc46af6f2c96c4130df13a67ebce30a2550af17a48637770
targets/mouth-lowerlip-volume-incr.target targets/mouth/mouth-lowerlip-volume-incr.target dbdaf045b00c67bf8672d53bc8cf94eb3e3dea316de6fe18a278f7080564c65d
targets/mouth-upperlip-volume-incr.target targets/mouth/mouth-upperlip-volume-incr.target b124cbd9b9be318264f61a143da603b42e0357ed92b4b6afd1b31a83daaf8568
targets/l-eye-scale-incr.target targets/eyes/l-eye-scale-incr.target f35550dc3170ca1c0aacae0b598ca139e4f1f913f2ccea146ec6ea5b4e050dbb
targets/r-eye-scale-incr.target targets/eyes/r-eye-scale-incr.target e1f4cb48575b60a46589635b99a8b87587ba82d7524a8ac1445ace0ba002e918
targets/l-ear-scale-incr.target targets/ears/l-ear-scale-incr.target 8112e638fb6ecc46569c527494f5b20acd0c5544d891dbf09c7876402eac384c
targets/r-ear-scale-incr.target targets/ears/r-ear-scale-incr.target 4fa34a2a4d7254fdb5ac514b85b755b8ed0d73ed21450778b2dcb64275a3619d
targets/l-hand-fingers-length-incr.target targets/armslegs/l-hand-fingers-length-incr.target 8208583f3f806b09a4c523da7f0a67206c8e47ca60390b389c2b717722628477
targets/r-hand-fingers-length-incr.target targets/armslegs/r-hand-fingers-length-incr.target 84d0cfff9a002a6be6cb6a1d7186f9782827af432671ffb5e0430bbbb9c2d33a
targets/l-hand-fingers-diameter-incr.target targets/armslegs/l-hand-fingers-diameter-incr.target 3ef4b754e4aee45a29484c85116462cad1a31d59f6f41c7b4e5949d439c1b133
targets/r-hand-fingers-diameter-incr.target targets/armslegs/r-hand-fingers-diameter-incr.target abef31ebfe5fcceb8b6fddb6a082d4629af078625cbbf64d46e0de626e0c6297
targets/l-eye-trans-in.target targets/eyes/l-eye-trans-in.target a92495e3f6cda144b3c37cc07734ee2735934d263e8c20e4b5763b21650ce26b
targets/r-eye-trans-in.target targets/eyes/r-eye-trans-in.target 4c494f3503b219b07782ebf78132da81f2b5711232825cf261dcd1ca57add3d6
targets/l-eye-trans-out.target targets/eyes/l-eye-trans-out.target ca961a4637517aeb689fa351e9d36abb3c04108a2870b26220f3c8cda027bdee
targets/r-eye-trans-out.target targets/eyes/r-eye-trans-out.target 02143e686611f18d36915ee70082234e37db3d38a791cb8e1a46c0c56c4be43c
targets/forehead-trans-backward.target targets/forehead/forehead-trans-backward.target f5f16d4c7837cbad69a3bd9dd6cfedd9b2b3232cd922ce37958988f8f952e015
targets/forehead-trans-forward.target targets/forehead/forehead-trans-forward.target b58ddd3e8a22c9b933b9b6a560599719b4f567ac49eb90560e4a65740eb938c0
GENPINS
# Age targets (generator 1.2.0: the old end of MakeHuman's young-old macro blend). Same licence and evidence.
while read -r local remote sha; do
  fetch "$local" "$BASE/$remote" "$sha"
done <<'AGEPINS'
targets/african-female-old.target targets/macrodetails/african-female-old.target c165e7caf01aaf45511ebc78a441c8c73ead13231af1a8c6666941345f088b61
targets/african-male-old.target targets/macrodetails/african-male-old.target 59ec94956b3525dbb30238d1239b2bce52adc3bfae091f12cd85d2570aa1933c
targets/asian-female-old.target targets/macrodetails/asian-female-old.target 1a90cb281df640df55fbce3acd6588f27b28affeb96a7f693f6f038aefc204d8
targets/asian-male-old.target targets/macrodetails/asian-male-old.target 36dc5a3a135ded33885e814806b0e3668ca5bf44bddcebdee48ae75ae68bc3d3
targets/caucasian-female-old.target targets/macrodetails/caucasian-female-old.target 6560982486c4b1a7a0b1d82b0ad3f09770c16b4f87c8f949537dc9cfc941a0b0
targets/caucasian-male-old.target targets/macrodetails/caucasian-male-old.target b0d2b1d58cba0358af59833740e70229265f7da1c20a11240f4123b7192cfd6d
targets/universal-female-old-minmuscle-minweight.target targets/macrodetails/universal-female-old-minmuscle-minweight.target 806f995cb9356c70645da92a6b64dddbd8de9ac5480420f64b6d1a651cff254d
targets/universal-female-old-minmuscle-averageweight.target targets/macrodetails/universal-female-old-minmuscle-averageweight.target 89c2756e3abacf3d2fb9fae1cc05e68c3e0a244ba2ff244a1f3831da5897a26b
targets/universal-female-old-minmuscle-maxweight.target targets/macrodetails/universal-female-old-minmuscle-maxweight.target 788850da7e8e75f74f37003a91473270d84a6e599b5851ed7a6fecafff8fdbd8
targets/universal-female-old-averagemuscle-minweight.target targets/macrodetails/universal-female-old-averagemuscle-minweight.target ebb291456482aab827ca0d0bb3928553b422ee0fc6900ae9c9d5fa75195dc23a
targets/universal-female-old-averagemuscle-averageweight.target targets/macrodetails/universal-female-old-averagemuscle-averageweight.target 4ba5396ddabda448ece15650a566fbebfbb10239256ccb201e8f883429e12249
targets/universal-female-old-averagemuscle-maxweight.target targets/macrodetails/universal-female-old-averagemuscle-maxweight.target c7ff884ece15a4ea161bf9843c9668261e486135aa4c408ecc88dd7e5bc366b2
targets/universal-female-old-maxmuscle-minweight.target targets/macrodetails/universal-female-old-maxmuscle-minweight.target 453f066a5972f59f40b238bc7d9e6ea68e96d0f1e49cf28f486c3c8c674c192b
targets/universal-female-old-maxmuscle-averageweight.target targets/macrodetails/universal-female-old-maxmuscle-averageweight.target c8ab63d583bd1bcf75a3bbbd6b5e43ee30782a704584ea01a3aecbfec510dc42
targets/universal-female-old-maxmuscle-maxweight.target targets/macrodetails/universal-female-old-maxmuscle-maxweight.target 11549de05d8ab39daee36ca692a56a737f3778006a89684c56f70208c2e7c452
targets/female-old-averagemuscle-averageweight-idealproportions.target targets/macrodetails/proportions/female-old-averagemuscle-averageweight-idealproportions.target d2efe289a062817d79ed8fa94bd52f3b947c7e81395703354e7fc185950ae7fa
targets/universal-male-old-minmuscle-minweight.target targets/macrodetails/universal-male-old-minmuscle-minweight.target 2d2f1bc78b1ac1f87adcf4e632a58bfb1237ab1f4b8b5527f2e6907d38b2364d
targets/universal-male-old-minmuscle-averageweight.target targets/macrodetails/universal-male-old-minmuscle-averageweight.target 761fbb7b920b2ebf0d00c94b5743709bc90a5a2a0410fe3d57dea34c99715751
targets/universal-male-old-minmuscle-maxweight.target targets/macrodetails/universal-male-old-minmuscle-maxweight.target 57ba4273844dfbf03b5548059b577901502354845f30389d9f4b083689b636a2
targets/universal-male-old-averagemuscle-minweight.target targets/macrodetails/universal-male-old-averagemuscle-minweight.target dd7cae80610fc806b424f0b26d43994060053c9dd15f141001ca4e60479ddd5e
targets/universal-male-old-averagemuscle-averageweight.target targets/macrodetails/universal-male-old-averagemuscle-averageweight.target 4ba5396ddabda448ece15650a566fbebfbb10239256ccb201e8f883429e12249
targets/universal-male-old-averagemuscle-maxweight.target targets/macrodetails/universal-male-old-averagemuscle-maxweight.target ac49086cf6a33f38fa3e0208c3036d335a70529e22f15f0836244b7c7448c10b
targets/universal-male-old-maxmuscle-minweight.target targets/macrodetails/universal-male-old-maxmuscle-minweight.target bfe62f32e70f1e178af19437c0e86af21a68afaaaffd0f255b5679d72545420b
targets/universal-male-old-maxmuscle-averageweight.target targets/macrodetails/universal-male-old-maxmuscle-averageweight.target 6385a3125af0dbc445b8f2a10100166ba93a7c62ac2d49a13557feb3791f2c74
targets/universal-male-old-maxmuscle-maxweight.target targets/macrodetails/universal-male-old-maxmuscle-maxweight.target cf232cbd26aff7177ec6e264e0a1024a4bb7696168c8040270f1990711cb1d49
targets/male-old-averagemuscle-averageweight-idealproportions.target targets/macrodetails/proportions/male-old-averagemuscle-averageweight-idealproportions.target d9452857903d18a2100ca26105d5a61083e7064fbe16f035863446728755ec20
AGEPINS

# Proxies fitted to the generated head (generator 1.2.0): eyes, eyebrows, eyelashes, teeth, tongue. They are not in the
# MakeHuman code repository; they come from MakeHuman's official system asset pack, whose metadata
# (packs/makehuman_system_assets.json) marks every asset "license": "CC0", and every .mhclo carries the same CC0
# header as the files above. The pack is 281 MB; it is downloaded once into ~/.cache/fae/ (outside the repository),
# pinned by sha256, and only the files below are extracted.
PACK_URL="https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip"
PACK_SHA="b542127a8e25547c7c29c19f2d1d2adb9a664c80396ecd694095dbc8028a0107"
PACK="${FAE_MH_PACK_CACHE:-$HOME/.cache/fae/mh-system-assets}/makehuman_system_assets_cc0.zip"
# Every extracted file is pinned too (path in the pack, sha256).
PROXIES=()
declare -A PROXY_SHA
while read -r f sha; do PROXIES+=("$f"); PROXY_SHA[$f]=$sha; done <<'PROXYPINS'
eyes/high-poly/high-poly.mhclo b183cfe37120ab726f9b3f2ea6cd3a64c44ce7b4bd91a77c841cf70c04f83a0d
eyes/high-poly/high-poly.obj da2493215b708a344c33dc72f2a9a5b8fa985dcc5a70ad3b208995cf871da8e1
eyes/materials/brown.mhmat 4abad93ce50541c08127721e77bce035640c9f16bed16cd0f5524b1cd5908465
eyes/materials/brown_eye.png 4659691c7295ad6206c78b003e5fd0e5f91dcd53032fa914a229bb48cabe424b
eyebrows/eyebrow001/eyebrow001.mhclo 54c8892c2ba577f4152d779ce1f20f7cd323beb8cbd9cb701796165c221b4f5b
eyebrows/eyebrow001/eyebrow001.obj 88b13146395133f3901715e11706cdfd293e5d6087ad7c5e01efe1485a26b513
eyebrows/eyebrow001/eyebrow001.png 9940f7d0b1b223709a19b05156ba6f6e9e4dbdbced02d7574f4d51d72c58967b
eyelashes/eyelashes01/eyelashes01.mhclo 5a86b29c15649273d723084954b7fa7bf199112571d4f58539b46734d397ee6b
eyelashes/eyelashes01/eyelashes01.obj f78f5b93fea1946fcae103d32c4f082dd9612a1ec2e7e2f90b03ebe59b0baf20
eyelashes/eyelashes01/eyelashes01.png 4b69c0fff2648874460e9caf80c31413c444218a5c50afebc425aeaa65484a35
teeth/teeth_base/teeth_base.mhclo 9edc3deff3bb97a95c791878064dd069a74a38f95ea6d9707a9ba68d888b3b5c
teeth/teeth_base/teeth_base.obj f55198069e55d360c4b4cc7ecb1cc292b2c7665753ab8b65eabf46a8783f2875
tongue/tongue01/tongue01.mhclo 61d825899cd78ff3146fa1324118060cb44b095fae1427d408c199ade74e3c9e
tongue/tongue01/tongue01.obj 12f4a6a9f85abae2ce3b4aa42d8119e1f679a437e0e89cb928ec68b29a7a1587
packs/makehuman_system_assets.json e86f1572432cfd062f372adddba4eb7c2e2e31280e96c29291a970320e0a5df0
PROXYPINS
need=0
for f in "${PROXIES[@]}"; do
  if ! { [[ -f "$DEST/proxies/$f" ]] && echo "${PROXY_SHA[$f]}  $DEST/proxies/$f" | sha256sum -c --status; }; then need=1; fi
done
if [[ $need == 1 ]]; then
  mkdir -p "$(dirname "$PACK")" "$DEST/proxies"
  if ! { [[ -f "$PACK" ]] && echo "$PACK_SHA  $PACK" | sha256sum -c --status; }; then
    curl -fsSL --retry 3 -o "$PACK.part" "$PACK_URL"
    if ! echo "$PACK_SHA  $PACK.part" | sha256sum -c --status; then
      echo "sha256 mismatch for the MakeHuman system asset pack — refusing to use it" >&2
      rm -f -- "$PACK.part"
      exit 1
    fi
    mv -- "$PACK.part" "$PACK"
  fi
  unzip -o -q "$PACK" "${PROXIES[@]}" -d "$DEST/proxies"
  for f in "${PROXIES[@]}"; do
    if ! echo "${PROXY_SHA[$f]}  $DEST/proxies/$f" | sha256sum -c --status; then
      echo "sha256 mismatch for proxy file $f — refusing to use it" >&2
      exit 1
    fi
  done
fi
echo "MakeHuman CC0 assets OK in $DEST"
