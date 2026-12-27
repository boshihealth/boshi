#!/usr/bin/env bash
# Updates Boshi to its latest release: backs up, gets the new code, takes the Medplum server through
# every version in between, then rebuilds and starts Boshi. Boshi is off while it works.
#
# Usage:  ./boshi update [version] [options]      (or: bash deploy/scripts/update.sh ...)
#   version             a release to go to, like 1.4.0, instead of the latest
#   --check             only say whether there is a newer release; changes nothing
#   --backup-to <dir>   where the backup goes (default: ~/boshi-backups)
#   --yes               don't ask before starting
#
# If it stops partway, it says what to do. Running it again carries on where it stopped.
set -euo pipefail

releases="${BOSHI_RELEASES_URL:-https://api.github.com/repos/boshihealth/boshi/releases}"

stop() {
  echo "$*" >&2
  exit 1
}
usage() {
  echo "Usage: ./boshi update [version] [--check] [--backup-to <folder>] [--yes]" >&2
  exit 2
}

# Getting the new code replaces this very file, and bash reads a script as it goes. So work from a
# copy. BOSHI_UPDATE_DEPLOY says which Boshi the copy is for.
if [[ -z "${BOSHI_UPDATE_DEPLOY:-}" ]]; then
  BOSHI_UPDATE_DEPLOY="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  BOSHI_UPDATE_TMP="$(mktemp -d)"
  export BOSHI_UPDATE_DEPLOY BOSHI_UPDATE_TMP
  cp "${BASH_SOURCE[0]}" "$BOSHI_UPDATE_TMP/update.sh"
  exec bash "$BOSHI_UPDATE_TMP/update.sh" "$@"
fi
deploy_dir="$BOSHI_UPDATE_DEPLOY"
tmp="$BOSHI_UPDATE_TMP"
trap 'rm -rf "$tmp"' EXIT

wanted="" check=0 yes=0 backup_to="$HOME/boshi-backups"
while (($#)); do
  case "$1" in
    --check) check=1 ;;
    --yes) yes=1 ;;
    --backup-to)
      [[ -n "${2:-}" ]] || usage
      backup_to="$2"
      shift
      ;;
    -*) usage ;;
    *)
      if [[ -n "$wanted" ]]; then usage; fi
      wanted="${1#v}"
      [[ "$wanted" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || stop "A version looks like 1.4.0."
      ;;
  esac
  shift
done
# A relative folder means relative to where the command was typed.
case "$backup_to" in /*) ;; *) backup_to="$PWD/$backup_to" ;; esac

# --- Versions

newer() { # is version $1 newer than version $2?
  local a b i
  IFS=. read -r -a a <<<"$1"
  IFS=. read -r -a b <<<"$2"
  for i in 0 1 2; do
    if ((10#${a[i]} != 10#${b[i]})); then
      ((10#${a[i]} > 10#${b[i]}))
      return
    fi
  done
  return 1
}
# These read a file of Boshi from standard input.
boshi_in() { sed -n 's/^  "version": "\([0-9.]*\)",*$/\1/p' | head -n 1; }
medplum_in() { sed -n 's/^ *image: medplum\/medplum-server:\([0-9.]*\)$/\1/p' | head -n 1; }
postgres_in() { sed -n 's/^ *image: postgres:\([0-9]*\).*$/\1/p' | head -n 1; }
at() { git show "$1:$2" 2>/dev/null || true; } # a file as it is in that release or commit

# --- Is this a Boshi that can be updated?

for tool in git curl docker; do
  command -v "$tool" >/dev/null || stop "This needs $tool, which isn't installed here."
done
cd "$deploy_dir"
repo="$(git rev-parse --show-toplevel 2>/dev/null)" ||
  stop "This copy of Boshi wasn't made with git clone, so it can't be updated in place.
Get a fresh copy with git clone, then move your data with a backup (see Restore in deploy/README.md)."
[[ "$(cd "$repo/deploy" 2>/dev/null && pwd -P)" == "$(pwd -P)" ]] ||
  stop "$deploy_dir isn't the deploy folder of its own clone of Boshi, so it can't be updated in place."
git remote get-url origin >/dev/null 2>&1 ||
  stop "This clone of Boshi has no \"origin\" to get releases from. Make a fresh one with git clone."
state="$(git rev-parse --absolute-git-dir)/boshi-update" # an update that is under way
saved() { if [[ -f "$state" ]]; then sed -n "s/^$1=//p" "$state"; fi; }

current="$(boshi_in <"$repo/package.json")"
[[ -n "$current" ]] || stop "Can't tell which version this is: package.json gives none."
head="$(git rev-parse HEAD)"

# Half-finished: the new code is in place, but the rest wasn't completed. (If the code is back at
# the old version, that update was undone, and there is nothing to finish.)
resuming=0
if [[ -f "$state" && "$(saved to_commit)" == "$head" ]]; then resuming=1; fi

# --- Which release?

if ((resuming)); then
  target="$(saved to)"
  if [[ -n "$wanted" && "$wanted" != "$target" ]]; then
    stop "The update to $target isn't finished. Run ./boshi update to finish it first."
  fi
  if ((check)); then
    echo "The update to Boshi $target isn't finished. Run ./boshi update to finish it."
    exit 0
  fi
else
  if [[ -n "$wanted" ]]; then url="$releases/tags/v$wanted"; else url="$releases/latest"; fi
  # Nothing about this server is sent, only an ordinary request.
  status="$(curl -sSL -m 30 -A update-check -H 'Accept: application/vnd.github+json' \
    -o "$tmp/release.json" -w '%{http_code}' "$url" 2>/dev/null)" ||
    stop "GitHub can't be reached, so there is no way to tell. Nothing was changed.
Check this computer's internet connection, then try again."
  case "$status" in
    200) ;;
    404)
      if [[ -n "$wanted" ]]; then
        stop "There is no release $wanted. See https://github.com/boshihealth/boshi/releases"
      fi
      echo "Boshi has no releases yet, so there is nothing to update to. You have $current."
      exit 0
      ;;
    403 | 429) stop "GitHub is limiting requests from this address. Try again in an hour. Nothing was changed." ;;
    *) stop "GitHub answered with an error ($status). Try again later. Nothing was changed." ;;
  esac
  # Quotes inside the release notes are escaped (\"), so only the real field can match.
  target="$({ grep -o '"tag_name": *"v[0-9]*\.[0-9]*\.[0-9]*"' "$tmp/release.json" || true; } |
    head -n 1 | sed 's/.*"v\(.*\)"$/\1/')"
  [[ -n "$target" ]] || stop "GitHub's answer has no version this script understands. Nothing was changed."

  if [[ "$target" == "$current" ]]; then
    echo "Boshi $current is up to date."
    exit 0
  fi
  if newer "$current" "$target"; then
    if [[ -z "$wanted" ]]; then
      echo "Boshi $current is newer than the latest release, $target. There is nothing to do."
      exit 0
    fi
    stop "You have $current, and going back to $target isn't possible this way: the records may already
be in a newer form. To go back, restore a backup made with $target (see deploy/README.md)."
  fi
  if [[ -z "${BOSHI_UPDATE_HANDED_OVER:-}" ]]; then
    echo "You have Boshi $current. Version $target is available."
    echo "What's new: https://github.com/boshihealth/boshi/releases/tag/v$target"
    if grep -q '"prerelease": *true' "$tmp/release.json"; then
      echo "NOTE: $target is a pre-release, meant for testing."
    fi
  fi
  if ((check)); then
    echo "To update, run: ./boshi update"
    exit 0
  fi
fi

# --- One at a time

lock="$state.lock"
if ! mkdir "$lock" 2>/dev/null; then
  if other="$(cat "$lock/pid" 2>/dev/null)" && [[ "$other" != "$$" ]] && kill -0 "$other" 2>/dev/null; then
    stop "Another update is already running."
  fi
fi
echo "$$" >"$lock/pid"
trap 'rm -rf "$tmp" "$lock"' EXIT

# --- Get the release, and check that this copy can move to it

changes="$(git status --porcelain --untracked-files=no)"
if [[ -n "$changes" ]]; then
  echo "Some of Boshi's own files were changed here, and an update would overwrite them:" >&2
  echo "$changes" >&2
  stop "To see the changes, run: git diff
Keep a copy of what you need, undo them with \"git checkout -- <file>\", then run this again.
Nothing was updated."
fi

if ((!resuming)); then
  if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
    git fetch --quiet --unshallow origin || stop "The release couldn't be downloaded. Nothing was changed."
  fi
  git fetch --quiet --no-tags origin "refs/tags/v$target:refs/tags/v$target" ||
    stop "The release couldn't be downloaded. Nothing was changed."
  [[ "$(at "v$target" package.json | boshi_in)" == "$target" ]] ||
    stop "Release $target doesn't carry its own version number, so something is wrong with it.
Nothing was changed."
  git merge-base --is-ancestor HEAD "v$target" ||
    stop "This copy of Boshi has changes (commits) that release $target doesn't have, so it can't be
updated in place. Nothing was changed."

  # The new release knows best how to update to itself, so hand over to its copy of this script.
  if [[ -z "${BOSHI_UPDATE_HANDED_OVER:-}" ]]; then
    at "v$target" deploy/scripts/update.sh >"$tmp/new.sh"
    if [[ -s "$tmp/new.sh" ]] && ! cmp -s "$tmp/new.sh" "${BASH_SOURCE[0]}"; then
      export BOSHI_UPDATE_HANDED_OVER=1
      set -- "$target" --backup-to "$backup_to"
      if ((yes)); then set -- "$@" --yes; fi
      echo
      exec bash "$tmp/new.sh" "$@" # the same process, so the lock and the folder stay ours
    fi
  fi
fi
to_commit="$(git rev-parse "v$target^{commit}")"

# --- Medplum. It can't skip a minor version, and its database can't go back.

running="$(docker compose ps -a --format '{{.Image}}' medplum-server | head -n 1)" ||
  stop "Docker isn't answering. Check that it is running and that you may use it. Nothing was changed."
running="${running##*:}"
[[ "$running" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
  stop "Boshi has to be running to be updated. Start it first:
  cd \"$deploy_dir\" && docker compose up -d
Nothing was changed."
new_medplum="$(at "v$target" deploy/compose.yaml | medplum_in)"
[[ -n "$new_medplum" ]] || stop "Can't tell which Medplum version release $target uses. Nothing was changed."

if ((!resuming)); then
  if [[ "$running" != "$(medplum_in <compose.yaml)" ]]; then
    stop "Boshi's files are for Medplum $(medplum_in <compose.yaml), but $running is running, so the code
was changed without an update. Go back to the version of Boshi you ran before, with
\"git checkout <version>\", then run this again. Don't start Boshi as it is. Nothing was changed."
  fi
  if [[ "$(at "v$target" deploy/compose.yaml | postgres_in)" != "$(postgres_in <compose.yaml)" ]]; then
    stop "Release $target needs a newer database program, which this command can't move to by itself.
See the release's notes. Nothing was changed."
  fi
fi

# deploy/medplum-versions.txt lists the last patch of each minor version, oldest first.
listed="$(at "v$target" deploy/medplum-versions.txt | sed 's/#.*//; s/[[:space:]]//g; /^$/d')"
steps="" knows_running=0
for version in $listed; do
  if [[ "${version%.*}" == "${running%.*}" ]]; then knows_running=1; fi
  if newer "$version" "$running" && ! newer "$version" "$new_medplum"; then steps="$steps $version"; fi
done
if [[ "$running" != "$new_medplum" ]]; then
  if newer "$running" "$new_medplum" || ((!knows_running)) || [[ "${steps##* }" != "$new_medplum" ]]; then
    stop "Release $target doesn't say how to get from Medplum $running to $new_medplum. Update to an
earlier release first: ./boshi update <version>. Nothing was changed."
  fi
fi

sql() { docker compose exec -T postgres psql -qtAX -v ON_ERROR_STOP=1 -U medplum -d medplum -c "$1" </dev/null; }
# Medplum changes the database's structure before it answers, and moves the data afterwards, one
# numbered job at a time. Gives "<last number done> <jobs under way> <next one failed: 0 or 1>".
data_moves() {
  sql "WITH done AS (SELECT \"dataVersion\" AS n FROM \"DatabaseMigration\" WHERE id = 1),
    jobs AS (SELECT nullif(content, '')::jsonb AS job, \"lastUpdated\" AS at FROM \"AsyncJob\"
      WHERE NOT deleted),
    moves AS (SELECT * FROM jobs WHERE job->>'type' = 'data-migration'
      AND job->'meta'->'project' IS NULL)
    SELECT done.n || ' ' ||
      (SELECT count(*) FROM moves WHERE job->>'status' IN ('accepted', 'active', 'queued')) || ' ' ||
      coalesce((SELECT (job->>'status' IN ('error', 'cancelled'))::int FROM moves
        WHERE (job->>'dataVersion')::int = done.n + 1 ORDER BY at DESC LIMIT 1), 0)
    FROM done"
}

if ((!resuming)); then
  moves="$(data_moves)" ||
    stop "Boshi's database isn't answering. Start Boshi first:
  cd \"$deploy_dir\" && docker compose up -d
Nothing was changed."
  if [[ "$(cut -d ' ' -f 2,3 <<<"$moves")" != "0 0" ]]; then
    stop "Medplum hasn't finished moving data after an earlier update. Try again in an hour. If it still
says this then, look at: docker compose logs medplum-server. Nothing was changed."
  fi
  if ! { command -v age && command -v age-keygen; } >/dev/null; then
    stop "The backup needs a small free tool called age, which isn't installed here.
Install it (Debian or Ubuntu: sudo apt install age; Mac: brew install age), then run this again.
Nothing was changed."
  fi
fi

# --- Room on the disk. Docker's own folder can't be seen from here on a Mac.

gb_free() { df -Pk "$1" 2>/dev/null | awk 'NR == 2 { print int($4 / 1048576) }'; }
need=4
for version in $steps; do need=$((need + 1)); done
docker_dir="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
free="$(gb_free "${docker_dir:-/}" || true)"
if [[ -n "$free" ]] && ((free < need)); then
  stop "The disk is too full: the update needs about $need GB, and $free GB is free.
\"docker image prune\" removes old versions Docker keeps. Nothing was changed."
fi

# --- Ask

echo
if ((resuming)); then
  backup="$(saved backup)" from="$(saved from)" from_commit="$(saved from_commit)"
  echo "The update from $from to $target stopped partway. This carries on with it."
  echo "Your backup from before: $backup"
else
  backup="" from="$current" from_commit="$head"
  echo "This will:"
  echo "  1. turn Boshi off, for several minutes or longer"
  echo "  2. make an encrypted backup in $backup_to"
  echo "  3. move Boshi's code from $from to $target"
fi
if [[ -n "$steps" ]]; then
  echo "  Medplum, which keeps the records, goes from $running${steps// / → }."
else
  echo "  Medplum, which keeps the records, stays at $running."
fi
if ((!yes)); then
  printf 'Type "update" to go on: '
  read -r answer || answer=""
  [[ "$answer" == update ]] || stop "Nothing was changed."
fi
echo

# --- From here on things change. Whatever goes wrong, say where that leaves Boshi.

our_services=(accounts connector backup web)
built=0 admin_app=""
stage=download
if ((resuming)); then stage=start; fi
write_state() {
  printf '%s\n' "from=$from" "from_commit=$from_commit" "to=$target" "to_commit=$to_commit" \
    "backup=$backup" "medplum_moved=$1" >"$state.new"
  mv "$state.new" "$state"
}
on_exit() {
  local code=$?
  trap - EXIT
  trap '' INT TERM HUP
  if [[ "$stage" != finished ]]; then
    if ((code == 0)); then code=1; fi
    {
      echo
      case "$stage" in
        download) echo "The update stopped before anything was changed. Boshi is still running." ;;
        before-medplum)
          echo "The update stopped before your records were touched. Going back to $from ..."
          if git checkout --quiet --detach "$from_commit" && docker compose start "${our_services[@]}"; then
            rm -f "$state"
            if [[ -n "$admin_app" ]]; then docker compose --profile admin start medplum-app || true; fi
            echo "Boshi $from is running again, with everything as it was."
            # The new release may have been built already, under the same names.
            if ((built)) && ! docker compose build --quiet; then
              echo "Before you next start Boshi by hand, run this in deploy: docker compose build"
            fi
            if [[ -n "$backup" ]]; then echo "The backup is kept: $backup"; fi
          else
            echo "That didn't work. To start $from again:"
            go_back
            echo "  docker compose up -d --build"
          fi
          ;;
        waiting)
          echo "Nothing is lost. Run ./boshi update again to carry on. Don't change Boshi's version by hand."
          ;;
        medplum | start)
          echo "The update did not finish. Your backup from before it is safe: $backup"
          echo
          echo "First try running it again: ./boshi update"
          echo "It carries on where it stopped. To see what went wrong:"
          echo "  cd \"$deploy_dir\" && docker compose ps -a && docker compose logs --tail 50 medplum-server"
          echo
          echo "Or go back to $from:"
          go_back
          echo "  docker compose build"
          if [[ "$(saved medplum_moved)" == 1 ]]; then
            printf '  bash scripts/restore.sh "%s" --skip-backup\n' "$backup"
          else
            echo "  docker compose up -d"
          fi
          ;;
      esac
    } >&2
  fi
  rm -rf "$tmp" "$lock"
  exit "$code"
}
go_back() {
  echo "  cd \"$deploy_dir\""
  echo "  git checkout --detach $from_commit"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

for version in $steps; do
  echo "Downloading Medplum $version ..."
  docker pull --quiet "medplum/medplum-server:$version" >/dev/null
done

if ((!resuming)); then
  admin_app="$(docker compose --profile admin ps --services --status running medplum-app 2>/dev/null || true)"

  # Off first, so nothing can be added after the backup.
  echo "Turning Boshi off ..."
  stage=before-medplum
  docker compose stop "${our_services[@]}"
  if [[ -n "$admin_app" ]]; then docker compose --profile admin stop medplum-app; fi

  echo "Backing up ..."
  bash "$deploy_dir/scripts/backup.sh" "$backup_to" | tee "$tmp/backup.txt"
  backup="$(sed -n 's/^Backup saved: \(.*\) ([^()]*)$/\1/p' "$tmp/backup.txt" | tail -n 1)"
  [[ -n "$backup" && -f "$backup/SHA256SUMS" ]] || stop "The backup can't be found, so the update won't go on."

  echo
  echo "Getting Boshi $target ..."
  write_state 0 # before the code moves, so a crash in between is noticed
  git checkout --quiet --detach "v$target"
fi

# In the new release's own way: adds settings it needs, and never changes existing ones.
if [[ -f scripts/generate-env.sh ]]; then
  sh scripts/generate-env.sh
fi
built=1
echo "Building Boshi $target. This can take a few minutes ..."
docker compose build --quiet

# --- Medplum, one version at a time

wait_for_medplum() { # version
  local tries=0 seen="" bad=0
  while :; do
    seen="$(docker compose ps -a --format '{{.State}} {{.Health}}' medplum-server | head -n 1)"
    case "$seen" in
      "running healthy") return 0 ;;
      exited* | dead*) bad=3 ;;
      restarting*) bad=$((bad + 1)) ;;
    esac
    if ((bad >= 3)); then stop "Medplum $1 did not start."; fi
    tries=$((tries + 1))
    if ((tries > 720)); then
      stage=waiting
      stop "Medplum $1 has been getting ready for an hour and isn't done."
    fi
    if ((tries % 12 == 0)); then echo "  still getting ready ..."; fi
    sleep "${BOSHI_UPDATE_POLL:-5}"
  done
}
wait_for_data() { # version
  # Between two jobs there is a moment without any, so it has to look finished three times running.
  local tries=0 quiet=0 last="" moves=""
  while ((quiet < 3)); do
    if moves="$(data_moves)"; then
      case "$moves" in
        *" 1") stop "Medplum $1 could not finish moving the records (step $((${moves%% *} + 1)))." ;;
        *" 0 0") if [[ "$moves" == "$last" ]]; then quiet=$((quiet + 1)); else quiet=1; fi ;;
        *) quiet=0 ;;
      esac
      last="$moves"
    fi
    tries=$((tries + 1))
    if ((tries > 2880)); then
      stage=waiting
      stop "Medplum $1 has been moving data for four hours and isn't done. It goes on by itself."
    fi
    if ((tries % 12 == 0)); then echo "  still moving data (step ${moves%% *} done) ..."; fi
    sleep "${BOSHI_UPDATE_POLL:-5}"
  done
}
start_medplum() { # version [option for "up"]. Uses the new release's settings, with this version of Medplum.
  local files=(-f compose.yaml)
  if [[ -f compose.override.yaml ]]; then files+=(-f compose.override.yaml); fi
  if [[ "$1" != "$new_medplum" ]]; then
    printf 'services:\n  medplum-server:\n    image: medplum/medplum-server:%s\n' "$1" >"$tmp/step.yaml"
    files+=(-f "$tmp/step.yaml")
  fi
  # An update of the Compose file may also bring a new patch of the database or cache.
  # shellcheck disable=SC2086 # no option, no argument
  docker compose --project-directory "$deploy_dir" "${files[@]}" up -d $2 medplum-server
  wait_for_medplum "$1"
  wait_for_data "$1"
}

# After an interruption, first let the version it had reached finish.
# Starting it afresh also makes it try a failed job again.
if ((resuming)) && [[ "$(saved medplum_moved)" == 1 ]]; then
  echo "Medplum $running ..."
  stage=medplum
  start_medplum "$running" --force-recreate
fi
for version in $steps; do
  echo "Medplum $version ..."
  write_state 1
  stage=medplum
  start_medplum "$version" ""
done

# --- Start everything

stage=start
echo "Starting Boshi $target ..."
docker compose up -d
wait_for_medplum "$new_medplum"
for service in "${our_services[@]}"; do
  tries=0
  until [[ "$(docker compose ps -a --format '{{.State}} {{.Health}}' "$service" | head -n 1)" == "running healthy" ]]; do
    tries=$((tries + 1))
    if ((tries > 60)); then stop "Boshi's $service service isn't healthy."; fi
    sleep "${BOSHI_UPDATE_POLL:-5}"
  done
done

stage=finished
rm -f "$state"
echo
echo "Boshi is now at $target. Open pages update themselves; if one looks odd, reload it."
echo "The backup from before is in $backup. Keep it until you've looked around."
if [[ -n "$admin_app" ]]; then
  echo "Medplum's admin app was turned off. To start it: docker compose --profile admin up -d"
fi
