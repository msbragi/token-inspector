package main

import (
	"flag"
	"io/fs"
	"log"
	"net/http"
	"os"

	"token-inspector/internal/config"
	"token-inspector/internal/server"
	"token-inspector/web"
)

func main() {
	addr := flag.String("addr", ":8090", "listen address")
	dev := flag.Bool("dev", false, "serve static files from ./web/static on disk (development mode)")
	configPath := flag.String("config", "", "path to JSON/JSONC config file (defaults to ./config.json if present)")
	flag.Parse()

	cfg, err := config.Load(*configPath)
	if err != nil {
		log.Fatalf("failed to load config: %v", err)
	}

	var staticFS fs.FS
	if *dev {
		staticFS = os.DirFS("./web/static")
	} else {
		sub, err := fs.Sub(web.StaticFS, "static")
		if err != nil {
			log.Fatalf("failed to create sub-FS: %v", err)
		}
		staticFS = sub
	}

	cfgPath := *configPath
	if cfgPath == "" {
		if _, err := os.Stat("config.json"); err == nil {
			cfgPath = "config.json"
		}
	}

	handler := server.NewHandlerWithConfigPath(staticFS, cfg, cfgPath)
	log.Printf("Token Inspector listening on %s (dev=%t, profile=%s)", *addr, *dev, cfg.ActiveProfile)
	if err := http.ListenAndServe(*addr, handler); err != nil {
		log.Fatalf("server error: %v", err)
	}
}
