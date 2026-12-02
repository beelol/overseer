# Fixture branch check (shell builtins only): a new or pushed branch under claude/ is refused.
IFS= read -r -d '' _input || :
bad=''
while read -r a b c d _ || [ -n "$a" ]; do
  [ -z "$a" ] && continue
  name=''
  if [ -n "$d" ]; then
    case $b in *[!0]*) ;; *) continue ;; esac
    case $c in refs/heads/*) name=${c#refs/heads/} ;; esac
  else
    case $a in *[!0]*) continue ;; esac
    case $b in *[!0]*) ;; *) continue ;; esac
    case $c in refs/heads/*) name=${c#refs/heads/} ;; esac
  fi
  case $name in claude/*) bad="$name" ;; esac
done < git-input
if [ -n "$bad" ]; then
  printf '{"refuse":"git-guard fixture: %s has a tool prefix; choose another branch name."}\n' "$bad"
else
  printf '{}\n'
fi
