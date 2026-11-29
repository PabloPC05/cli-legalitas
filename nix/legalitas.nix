{
  lib,
  stdenvNoCC,
  makeWrapper,
  nodejs_22,
}:

stdenvNoCC.mkDerivation {
  pname = "legalitas";
  version = "1.1.0";

  src = lib.fileset.toSource {
    root = ../src;
    fileset = lib.fileset.unions [
      ../src/legalitas.mjs
      ../src/nativo.mjs
      ../src/login.mjs
      ../src/lib
    ];
  };

  nativeBuildInputs = [ makeWrapper ];
  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/legalitas
    cp -r legalitas.mjs nativo.mjs login.mjs lib $out/lib/legalitas/
    makeWrapper ${lib.getExe nodejs_22} $out/bin/legalitas \
      --add-flags --disable-warning=UNDICI-EHPA \
      --add-flags $out/lib/legalitas/legalitas.mjs
    runHook postInstall
  '';

  meta = {
    description = "legalitas: CLI sin dependencias para el asistente de IA de Legálitas";
    license = lib.licenses.asl20;
    mainProgram = "legalitas";
    platforms = lib.platforms.linux ++ lib.platforms.darwin;
  };
}
