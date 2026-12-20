package main

import (
	"flag"
	"fmt"
	"os"

	"river-survey-replay/stream-emulator/internal/streamsim"
)

func main() {
	input := flag.String("input", "", "directory containing nav.csv and beams.csv")
	output := flag.String("output", "", "directory for reconstructed CSVs and the receiver report")
	scenario := flag.String("scenario", "ideal", "transport scenario: ideal, degraded, lossy or congested")
	seed := flag.Uint64("seed", 42, "deterministic seed")
	reorderWindow := flag.Int64("reorder-window", -1, "override reorder window (ms)")
	navLoss := flag.Float64("nav-loss", -1, "override navigation packet loss rate")
	beamLoss := flag.Float64("beam-loss", -1, "override bathymetry ping packet loss rate")
	navDelayMin := flag.Int64("nav-delay-min", -1, "override navigation minimum delay (ms)")
	navDelayMax := flag.Int64("nav-delay-max", -1, "override navigation maximum delay (ms)")
	beamDelayMin := flag.Int64("beam-delay-min", -1, "override bathymetry minimum delay (ms)")
	beamDelayMax := flag.Int64("beam-delay-max", -1, "override bathymetry maximum delay (ms)")
	flag.Parse()

	if *input == "" || *output == "" {
		fmt.Fprintln(os.Stderr, "usage: emulator -input <dir> -output <dir> [-scenario ideal|degraded|lossy|congested] [-seed N]")
		os.Exit(2)
	}
	overrides := streamsim.Overrides{}
	if *reorderWindow >= 0 {
		overrides.ReorderWindowMs = reorderWindow
	}
	if *navLoss >= 0 {
		overrides.NavLossRate = navLoss
	}
	if *beamLoss >= 0 {
		overrides.BeamLossRate = beamLoss
	}
	if *navDelayMin >= 0 {
		overrides.NavDelayMinMs = navDelayMin
	}
	if *navDelayMax >= 0 {
		overrides.NavDelayMaxMs = navDelayMax
	}
	if *beamDelayMin >= 0 {
		overrides.BeamDelayMinMs = beamDelayMin
	}
	if *beamDelayMax >= 0 {
		overrides.BeamDelayMaxMs = beamDelayMax
	}
	cfg, err := streamsim.NewConfig(*scenario, *seed, overrides)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	result, err := streamsim.Run(*input, *output, cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Printf("stream emulator: scenario=%s seed=%d window=%dms\n", cfg.Scenario, cfg.Seed, cfg.ReorderWindowMs)
	fmt.Printf("  input:  nav packets=%d, beam pings=%d, beam rows=%d\n",
		result.Report.Input.NavPackets, result.Report.Input.BeamPings, result.Report.Input.BeamRows)
	fmt.Printf("  nav:    committed=%d, lost=%d, late-dropped=%d\n",
		result.NavReport.PacketsCommit, result.NavReport.TransportLost, result.NavReport.LateDropped)
	fmt.Printf("  beams:  committed=%d pings/%d rows, lost=%d, late-dropped=%d\n",
		result.Output.BeamPings, result.Output.BeamRows,
		result.BeamReport.TransportLost, result.BeamReport.LateDropped)
	fmt.Printf("  output: %s\n", *output)
}
