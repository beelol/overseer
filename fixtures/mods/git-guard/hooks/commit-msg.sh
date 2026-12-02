# Fixture commit-msg check (shell builtins only): a message with a Co-Authored-By trailer is refused.
IFS= read -r -d '' _input || :
found=no
while IFS= read -r line || [ -n "$line" ]; do
  case $line in
    [Cc]o-[Aa]uthored-[Bb]y:*) found=yes ;;
  esac
done < message
if [ $found = yes ]; then
  printf '{"refuse":"git-guard fixture: remove the Co-Authored-By trailer and commit again."}\n'
else
  printf '{}\n'
fi
