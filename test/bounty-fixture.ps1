param(
  [Parameter(Mandatory)][string]$Project,
  [Parameter(Mandatory)][string]$Game,
  [Parameter(Mandatory)][string]$Jdk
)
# Explicit local acceptance only. Build the user's fixture in a fresh private directory.
$ErrorActionPreference='Stop'
$projectPath=(Resolve-Path -LiteralPath $Project).Path
$core=Join-Path (Resolve-Path -LiteralPath $Game).Path 'starsector-core'
$javaPath=Join-Path $Game 'jre/bin/java.exe'
$javacPath=Join-Path $Jdk 'bin/javac.exe'
$cp=(@('starfarer.api.jar','starfarer_obf.jar','fs.common_obf.jar','lwjgl.jar','lwjgl_util.jar','json.jar','log4j-1.2.9.jar') | ForEach-Object {Join-Path $core $_}) -join ';'
$files=@('src/empyrean/EmpyreanIds.java','src/empyrean/campaign/BountyProgress.java','src/empyrean/campaign/EmpyreanBounty.java','tests/empyrean/tests/TestSupport.java','tests/empyrean/tests/CampaignBountyTest.java') | ForEach-Object {Join-Path $projectPath $_}
$out=Join-Path $PSScriptRoot ('../.local/bounty-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $out -Force | Out-Null
Push-Location -LiteralPath $out
try {
  & $javacPath -proc:none --release 8 -encoding UTF-8 -classpath $cp -d . @files
  if ($LASTEXITCODE){throw 'Bounty fixture compilation failed'}
  & $javaPath -ea -cp ('.;'+$cp) empyrean.tests.CampaignBountyTest
  if ($LASTEXITCODE){throw 'Bounty fixture failed'}
  # Reuse the original private mock fleet in a second, local-only test class.
  $template=Get-Content -LiteralPath $files[-1] -Raw -Encoding utf8
  $start=$template.IndexOf('Fixture world = new Fixture();')
  $end=$template.IndexOf('private static final class Fixture')
  if($start -lt 0 -or $end -le $start){throw 'Fixture layout changed'}
  $cases=@'
        Fixture world = new Fixture();
        EmpyreanBounty.install();
        world.accept();
        EmpyreanBounty task = world.bounty();
        FleetMemberAPI original = world.enemy.members.remove(0);
        task.reportBattleOccurred(world.enemy.fleet,world.enemy.fleet,world.battle(false,false));
        near(0f,world.player.credits.get());
        task.reportBattleOccurred(world.enemy.fleet,world.player.fleet,world.battle(true,true));
        near(250000f,world.player.credits.get());
        require(task.progress.defeated && !task.progress.recovered,"Later win when flagship already missing");
        System.out.println("PROBE A: NPC removes flagship -> no pay; later player win over escorts -> 250000, recovered=false");
        world = new Fixture();
        EmpyreanBounty.install();
        world.accept();
        task=world.bounty();
        original=world.enemy.members.remove(0);
        task.reportShipsRecovered(Collections.singletonList(original), null);
        require(task.progress.recovered && !task.progress.defeated,"Recovery before battle callback");
        near(0f,world.player.credits.get());
        task.reportBattleOccurred(world.enemy.fleet,world.player.fleet,world.battle(true,true));
        near(250000f,world.player.credits.get());
        require(task.progress.recovered && task.progress.defeated,"Final state after reordered callbacks");
        System.out.println("PROBE B: recovery first -> recovered=true, paid=0; victory callback -> 250000, recovered=true");
        System.out.println("EXTRA PROBES PASS: "+assertions+" checks");
    }

'@
  $copy=$template.Substring(0,$start)+$cases+$template.Substring($end)
  [IO.File]::WriteAllText((Join-Path $pwd 'BountyProbe.java'),$copy.Replace('CampaignBountyTest','BountyProbe'),[Text.UTF8Encoding]::new($false))
  & $javacPath -proc:none --release 8 -encoding UTF-8 -classpath ('.;'+$cp) -d . BountyProbe.java
  if ($LASTEXITCODE){throw 'Probe compilation failed'}
  & $javaPath -ea -cp ('.;'+$cp) empyrean.tests.BountyProbe
  if ($LASTEXITCODE){throw 'Additional probes failed'}
} finally {Pop-Location}
