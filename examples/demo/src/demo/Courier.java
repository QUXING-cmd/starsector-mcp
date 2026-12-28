package demo;

/** Small static-analysis sample. No game jar is required to inspect it. */
public class Courier {
    static final String KEY = "dawn.delivery";
    static final int FEE = 1200;
    public interface Port {
        java.util.Map<String, Object> getPersistentData();
        Port getIntelManager();
        void addIntel(Object task);
        void addFleetMember(String id);
        Port getCredits();
        void add(int value);
    }
    private final Port sector, fleet, cargo;
    public Courier(Port context) { sector = fleet = cargo = context; }

    public void onGameLoad(boolean fresh) {
        sector.getPersistentData().put(KEY, this);
        sector.getIntelManager().addIntel(this);
    }

    public void acceptMission() {
        fleet.addFleetMember("demo_dawn_standard");
    }

    public void reportBattleOccurred(boolean delivered) {
        if (delivered) cargo.getCredits().add(FEE);
    }
}
