# fleet-host

Installed on any tenant machine (`curl … | sh`, then `fleet-host register --token <token>`).
Registers the machine as a computer, then manages one long-lived container per agent (its "laptop")
through a `LaptopManager` (Docker first; ECS/k8s later). Pull-based, so it works behind NAT.
