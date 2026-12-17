{
  description = "Hotline development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in {
      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShellNoCC {
          packages = with pkgs; [
            nodejs_22
            pnpm_11
            just
            git
            direnv
            shellcheck
          ];

          shellHook = ''
            if [ -d .githooks ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
              hooks_path="$(git config --get core.hooksPath || true)"
              if [ -z "$hooks_path" ]; then
                git config core.hooksPath .githooks
                echo "Hotline: enabled Git hooks (.githooks)."
              fi
            fi

            echo "Hotline dev shell ready. Run 'just setup' once, then 'just check'. See CONTRIBUTING.md."
          '';
        };
      });
    };
}
