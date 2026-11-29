{
  description = "cli-legalitas: CLI sin dependencias para el asistente de IA de Legálitas";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (pkgs: rec {
        legalitas = pkgs.callPackage ./nix/legalitas.nix { };
        default = legalitas;
      });
    };
}
