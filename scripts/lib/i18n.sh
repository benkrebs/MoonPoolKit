# shellcheck shell=bash
# Message language for the MoonPoolKit scripts (sourced, Bash 3.2 compatible).
# German by default; English when MOONPOOL_LANG=en, or MOONPOOL_LANG is unset and LC_ALL/LANG starts with "en".
# scripts/install.sh carries an inline copy (it runs standalone via curl | bash).

mp_detect_lang() {
  case "${MOONPOOL_LANG:-}" in
    en* | EN*) printf 'en' ;;
    ?*) printf 'de' ;;
    *)
      case "${LC_ALL:-${LANG:-}}" in
        en*) printf 'en' ;;
        *) printf 'de' ;;
      esac
      ;;
  esac
}
MP_LANG="$(mp_detect_lang)"
export MP_LANG

# t GERMAN ENGLISH: prints the text for the active language (no newline).
t() { if [[ "$MP_LANG" == en ]]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }
